// How a model is asked for one structured answer, and how the answer is read (ADR-0066). The
// extractor, the recap and the memory reader share it.
//
// - Anthropic is forced to call one tool, strict where its limits allow (ADR-0025).
// - Groq is asked for strict structured output instead. Its docs say the answer always fits the
//   schema; live, it doesn't always, and Groq then refuses the whole answer, as it did for a forced
//   tool call. The refused answer comes with the error, so it's read and repaired all the same.
//   The docs don't say whether the schema's descriptions reach the model, so they go in the prompt,
//   once, and the schema goes without them.
// - If Groq refuses the strict request itself, the same call goes on as the forced tool call.
// - An answer that only leaves out fields that may be null, gives one as an object that says nothing,
//   or adds fields the schema doesn't have, is repaired (`repaired`). Anything else that's wrong is
//   asked for once more, with the problems listed.
import type { LlmProvider, ModelRejection, ModelRejectionRule } from "@earshot/core";
import {
  APICallError,
  generateText,
  type JSONSchema7,
  jsonSchema,
  type LanguageModel,
  NoObjectGeneratedError,
  Output,
  ToolChoiceViolationError,
  tool,
} from "ai";
import type { z } from "zod";
import { type CallFailure, classifyCallError, extractionError } from "./errors";
import { type LlmPriceRow, llmCostUsd, roundUsd } from "./prices";
import { describeIssues, rejectionsOf } from "./schema";
import { addUsage, fromSdkUsage, type TokenUsage, ZERO_USAGE } from "./usage";

type SchemaNode = { readonly [key: string]: unknown };
type ProviderOptions = NonNullable<Parameters<typeof generateText>[0]["providerOptions"]>;

/** One structured answer: the tool that asks for it, and the same request as plain JSON. */
export interface AnswerForm {
  /** The tool's name; the JSON schema's too. */
  readonly name: string;
  readonly description: string;
  /** What `toToolSchema` made. */
  readonly schema: SchemaNode;
  /**
   * The prompt's words that ask for the call, and what they say when there's no tool: a model told
   * to call a tool it doesn't have tries to, and Groq refuses that.
   */
  readonly wording: { readonly tool: string; readonly json: string };
  /** What a retry says when there was no answer, and when it was cut off. */
  readonly noCall: string;
  readonly truncated: string;
}

/**
 * How many tokens an answer may take, hidden reasoning included. Groq holds all of it against the
 * minute's tokens before it starts, so the first try asks for little, and one that was cut off asks
 * for more (ADR-0068).
 */
export interface OutputRoom {
  readonly first: number;
  readonly cutOff: number;
}

/** What one run learned that the next should know, when a rate limit or a 5xx came between them. */
export interface AskProgress {
  /** Why the last answer was rejected: field paths and fixed messages, for the model only. */
  problems?: readonly string[];
  /** Groq refused the strict request, so it's asked with the tool from here on. */
  toolOnly?: boolean;
  /** An answer didn't fit, so the rest are asked for with `OutputRoom.cutOff`. */
  moreRoom?: boolean;
  /** The requests that may still be made; no limit but the run's own when absent. */
  requestsLeft?: number;
}

export type ParsedAnswer<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly problems: readonly string[];
      readonly rejections: readonly ModelRejection[];
    };

export interface Ask<T> {
  readonly form: AnswerForm;
  readonly provider: LlmProvider;
  readonly model: LanguageModel;
  /** Whether to ask for a strict tool, which only Anthropic has. */
  readonly strictTool: boolean;
  /** The options of a strict JSON answer, for a provider that has one (Groq). */
  readonly jsonOptions?: ProviderOptions | undefined;
  readonly providerOptions: ProviderOptions;
  /** Marks the tool and the system prompt for the provider's cache. */
  readonly cache?: ProviderOptions | undefined;
  readonly room: OutputRoom;
  readonly instructions: string;
  readonly prompt: string;
  readonly price: LlmPriceRow;
  readonly signal: AbortSignal;
  readonly now: () => number;
  /** Checks the calls' inputs (one, except when a model makes several). */
  readonly parse: (inputs: readonly unknown[], by: ModelRejection["by"]) => ParsedAnswer<T>;
  readonly progress?: AskProgress | undefined;
}

export interface Answer<T> {
  readonly value: T;
  readonly usage: TokenUsage;
  readonly costUsd: number;
  /** Requests made: 2 after one rejected answer, and one more if the strict request was refused. */
  readonly attempts: number;
  readonly latencyMs: number;
  /** Why answers were rejected on the way: fixed codes and field names. */
  readonly rejections: readonly ModelRejection[];
}

const REFUSED: CallFailure = { code: "refused", retryable: false, detail: "content_filter" };
const INVALID: CallFailure = {
  code: "invalid_output",
  retryable: false,
  detail: "validation_failed_twice",
};
/** What a cut-off answer is told when the next has more room: nothing should be left out. */
const CUT_OFF = "the answer was cut off; there is room for all of it now, so give it in full";
/** The answers one run takes: the first, and one more with the first's problems. */
const MAX_ANSWERS = 2;

type Reply =
  | {
      readonly kind: "inputs";
      readonly inputs: readonly unknown[];
      readonly by: "provider" | "earshot";
    }
  | {
      readonly kind: "invalid";
      readonly problem: string;
      readonly rule: ModelRejectionRule;
      readonly by: "provider" | "earshot";
    }
  | { readonly kind: "refused" }
  /** The provider won't take a strict JSON request; `failure` says so if there's no other way. */
  | { readonly kind: "no_json"; readonly failure: CallFailure }
  | { readonly kind: "failed"; readonly failure: CallFailure };

/** The user message for a retry: the prompt, then why the last answer was rejected. */
function withProblems(prompt: string, problems: readonly string[], name: string, json: boolean) {
  const list = problems.map((problem) => `- ${problem}`).join("\n");
  return json
    ? `${prompt}\n\nYour previous answer was rejected:\n${list}\nAnswer again with the JSON corrected.`
    : `${prompt}\n\nYour previous ${name} call was rejected:\n${list}\nCall ${name} again with the input corrected.`;
}

/**
 * Asks for one answer, and once more if it fails its checks. Throws `ExtractionError` for every
 * provider or validation failure, carrying the attempts, latency, usage, and cost so far.
 */
export async function askModel<T>(ask: Ask<T>): Promise<Answer<T>> {
  const progress = ask.progress ?? {};
  let usage = ZERO_USAGE;
  let costUsd = 0;
  let latencyMs = 0;
  let attempts = 0;
  let answers = 0;
  const rejections: ModelRejection[] = [];
  const fail = (failure: CallFailure) =>
    extractionError(failure, {
      attempts,
      latencyMs,
      usage,
      costUsd,
      ...(rejections.length > 0 ? { rejections } : {}),
    });
  const mayAsk = () => progress.requestsLeft === undefined || progress.requestsLeft > 0;

  while (answers < MAX_ANSWERS && (attempts === 0 || mayAsk())) {
    const json = ask.jsonOptions !== undefined && progress.toolOnly !== true;
    const started = ask.now();
    const { reply, tokens } = await request(ask, json, progress);
    latencyMs += ask.now() - started;
    attempts += 1;
    if (progress.requestsLeft !== undefined) progress.requestsLeft -= 1;
    if (tokens) {
      usage = addUsage(usage, tokens);
      costUsd = roundUsd(costUsd + llmCostUsd(tokens, ask.price));
    }
    if (reply.kind === "refused") throw fail(REFUSED);
    if (reply.kind === "failed") throw fail(reply.failure);
    if (reply.kind === "no_json") {
      progress.toolOnly = true;
      if (!mayAsk()) throw fail(reply.failure);
      continue;
    }
    answers += 1;
    // Groq can refuse an answer it cut off, and doesn't always say that's why. So any answer that
    // couldn't be read gets the room, not only one that's known to be cut off.
    const grows =
      reply.kind === "invalid" && !progress.moreRoom && ask.room.cutOff > ask.room.first;
    if (grows) progress.moreRoom = true;
    const parsed: ParsedAnswer<T> =
      reply.kind === "inputs"
        ? ask.parse(reply.inputs, reply.by)
        : {
            ok: false,
            problems: [grows && reply.rule === "truncated" ? CUT_OFF : reply.problem],
            rejections: [{ attempt: 1, by: reply.by, field: null, rule: reply.rule }],
          };
    if (parsed.ok) {
      return {
        value: parsed.value,
        usage,
        costUsd,
        attempts,
        latencyMs: Math.round(latencyMs),
        rejections,
      };
    }
    progress.problems = parsed.problems;
    rejections.push(...parsed.rejections.map((rejection) => ({ ...rejection, attempt: attempts })));
  }
  throw fail(INVALID);
}

/** One request, and what came back. */
async function request<T>(
  ask: Ask<T>,
  json: boolean,
  { problems, moreRoom }: AskProgress,
): Promise<{ readonly reply: Reply; readonly tokens: TokenUsage | undefined }> {
  const { form } = ask;
  // Usage arrives through the callback even when the SDK then throws (a forced tool that wasn't
  // called, an answer that isn't JSON), because those tokens are billed too.
  let tokens: TokenUsage | undefined;
  const instructions = json ? jsonInstructions(form, ask.instructions) : ask.instructions;
  const common = {
    model: ask.model,
    instructions: ask.cache
      ? { role: "system" as const, content: instructions, providerOptions: ask.cache }
      : instructions,
    messages: [
      {
        role: "user" as const,
        content: problems ? withProblems(ask.prompt, problems, form.name, json) : ask.prompt,
      },
    ],
    maxRetries: 0,
    maxOutputTokens: moreRoom ? ask.room.cutOff : ask.room.first,
    abortSignal: ask.signal,
    onLanguageModelCallEnd: (event: { usage: Parameters<typeof fromSdkUsage>[0] }) => {
      tokens = fromSdkUsage(event.usage);
    },
  };
  try {
    if (json) {
      const result = await generateText({
        ...common,
        output: Output.object({
          // No `validate`, as for the tool below: every check runs in `ask.parse`.
          schema: jsonSchema(strictSchema(form.schema) as JSONSchema7),
          name: form.name,
        }),
        providerOptions: ask.jsonOptions ?? {},
      });
      tokens ??= fromSdkUsage(result.usage);
      return { reply: readText(form, result.text, result.finishReason), tokens };
    }
    const result = await generateText({
      ...common,
      tools: {
        [form.name]: tool({
          description: form.description,
          // No `validate`: the SDK only parses the JSON, and every check runs with Zod.
          inputSchema: jsonSchema(form.schema as JSONSchema7),
          ...(ask.strictTool ? { strict: true } : {}),
          // Tools come first in the prompt, so this caches a prefix every session shares.
          ...(ask.cache ? { providerOptions: ask.cache } : {}),
        }),
      },
      toolChoice: { type: "tool", toolName: form.name },
      providerOptions: ask.providerOptions,
    });
    tokens ??= fromSdkUsage(result.usage);
    return { reply: readCalls(form, result.content, result.finishReason), tokens };
  } catch (error) {
    return { reply: readError(ask, json, error), tokens };
  }
}

const invalid = (
  problem: string,
  rule: ModelRejectionRule,
  by: ModelRejection["by"] = "earshot",
): Reply => ({ kind: "invalid", problem, rule, by });

/** An answer with nothing in it: a refusal, one that ran out of room, or none at all. */
function nothing(form: AnswerForm, finishReason: string | undefined, json: boolean): Reply {
  if (finishReason === "content-filter") return { kind: "refused" };
  if (finishReason === "length") return invalid(form.truncated, "truncated");
  return invalid(
    json ? "the reply was empty; answer with the JSON object" : form.noCall,
    "no_call",
  );
}

function readText(form: AnswerForm, text: string, finishReason: string | undefined): Reply {
  if (text.trim() === "") return nothing(form, finishReason, true);
  const input = parseJson(text);
  if (typeof input === "object" && input !== null) {
    return { kind: "inputs", inputs: [input], by: "earshot" };
  }
  return finishReason === "length" || finishReason === "content-filter"
    ? nothing(form, finishReason, true)
    : invalid("the answer wasn't a valid JSON object", "not_json");
}

/** The parts of a generateText content part this module reads. */
interface ContentPartShape {
  readonly type: string;
  readonly toolName?: string;
  readonly input?: unknown;
}

/** Reads the forced tool call out of a response. Anthropic can, in principle, make several. */
function readCalls(
  form: AnswerForm,
  content: readonly ContentPartShape[],
  finishReason: string,
): Reply {
  const calls = content.filter((part) => part.type === "tool-call" && part.toolName === form.name);
  if (calls.length === 0) return nothing(form, finishReason, false);
  // Claude sends what it had of a call that was cut off. The repair would take it as finished, with
  // nothing said in the fields it hadn't reached.
  if (finishReason === "length") return invalid(form.truncated, "truncated");
  if (calls.some((call) => typeof call.input === "string")) {
    return invalid(`the ${form.name} arguments weren't valid JSON`, "not_json");
  }
  return { kind: "inputs", inputs: calls.map((call) => call.input), by: "earshot" };
}

/** What a thrown error says: an answer after all, a refusal, or a failed call. */
function readError<T>(ask: Ask<T>, json: boolean, error: unknown): Reply {
  // AI SDK 7 throws when a forced tool isn't called, and when a JSON answer doesn't parse.
  if (ToolChoiceViolationError.isInstance(error)) {
    return nothing(ask.form, error.finishReason, false);
  }
  if (NoObjectGeneratedError.isInstance(error)) {
    return readText(ask.form, error.text ?? "", error.finishReason);
  }
  const failure = classifyCallError(error, ask.signal, ask.now());
  if (ask.provider !== "groq" || !APICallError.isInstance(error) || ask.signal.aborted) {
    return { kind: "failed", failure };
  }
  if (error.statusCode !== 400 && error.statusCode !== 422) return { kind: "failed", failure };
  return (
    groqRefusedAnswer(ask.form, error.responseBody) ??
    (json ? { kind: "no_json", failure } : { kind: "failed", failure })
  );
}

/**
 * Groq checks an answer against the schema itself and answers 400 when it doesn't fit, with the
 * model's output in `failed_generation`. That's invalid output, not a provider error: the answer is
 * read back out and checked here, so the retry gets the same problems as for any other invalid one,
 * and an answer that passes is used as it is. Undefined for a 400 about the request.
 */
function groqRefusedAnswer(form: AnswerForm, body: string | undefined): Reply | undefined {
  const failure = (parseJson(body) as { error?: Record<string, unknown> } | null | undefined)
    ?.error;
  if (
    failure?.failed_generation === undefined &&
    failure?.code !== "tool_use_failed" &&
    failure?.code !== "json_validate_failed"
  ) {
    return undefined;
  }
  // A strict answer that ran out of room is refused too: "max completion tokens reached before
  // generating a valid document".
  if (OUT_OF_ROOM.test(`${failure.message} ${failure.failed_generation}`)) {
    return invalid(form.truncated, "truncated", "provider");
  }
  const generation = parseJson(failure.failed_generation);
  const call = Array.isArray(generation) ? generation[0] : generation;
  const args = (call as { arguments?: unknown } | null | undefined)?.arguments;
  const input = typeof args === "string" ? parseJson(args) : (args ?? call);
  return typeof input === "object" && input !== null
    ? { kind: "inputs", inputs: [input], by: "provider" }
    : invalid(`the ${form.name} answer didn't match its schema`, "schema_mismatch", "provider");
}

const OUT_OF_ROOM = /\bmax(?:imum)? completion tokens\b/iu;

function parseJson(text: unknown): unknown {
  if (typeof text !== "string") return text;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// ─── The schema ───────────────────────────────────────────────────────────────────────────────

/**
 * The schema for Groq's strict mode: a literal is an `enum` of one, since its docs list `enum` and
 * not `const`, and there are no descriptions, which `describeShape` puts in the prompt.
 */
export function strictSchema(node: SchemaNode): SchemaNode {
  const out: { [key: string]: unknown } = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "description") continue;
    if (key === "const") out.enum = [value];
    else if (key === "properties") {
      out.properties = Object.fromEntries(
        Object.entries(value as Record<string, SchemaNode>).map(([name, property]) => [
          name,
          strictSchema(property),
        ]),
      );
    } else if (key === "anyOf") out.anyOf = (value as SchemaNode[]).map(strictSchema);
    else if (key === "items") out.items = strictSchema(value as SchemaNode);
    else out[key] = value;
  }
  return out;
}

const propertiesOf = (node: SchemaNode) =>
  Object.entries((node.properties ?? {}) as Record<string, SchemaNode>);

/**
 * The schema as the prompt shows it: its shape with the descriptions as comments, each said once,
 * at its first place. Much shorter than the JSON Schema.
 */
export function describeShape(schema: SchemaNode): string {
  const said = new Set<string>();
  const comment = (node: SchemaNode, label = ""): string[] => {
    const text = node.description;
    if (typeof text !== "string" || said.has(text)) return [];
    said.add(text);
    return [`// ${label}${text}`];
  };
  const render = (node: SchemaNode, indent: string): { notes: string[]; text: string } => {
    if (Array.isArray(node.anyOf)) {
      const parts = (node.anyOf as SchemaNode[]).map((part) => render(part, indent));
      return {
        notes: parts.flatMap((part) => part.notes),
        text: parts.map((part) => part.text).join(" | "),
      };
    }
    if (node.const !== undefined) return { notes: [], text: JSON.stringify(node.const) };
    if (Array.isArray(node.enum)) {
      return { notes: [], text: node.enum.map((value) => JSON.stringify(value)).join(" | ") };
    }
    if (node.type === "array") {
      const items = render((node.items ?? {}) as SchemaNode, indent);
      return { notes: items.notes, text: `Array<${items.text}>` };
    }
    if (node.type !== "object") return { notes: [], text: [node.type].flat().join(" | ") };
    const properties = propertiesOf(node);
    if (properties.every(([, property]) => ["string", "number"].includes(String(property.type)))) {
      return {
        notes: properties.flatMap(([name, property]) => comment(property, `${name}: `)),
        text: `{ ${properties.map(([name, p]) => `${name}: ${render(p, indent).text}`).join(", ")} }`,
      };
    }
    const inner = `${indent}  `;
    const lines = comment(node).map((line) => `${inner}${line}`);
    for (const [name, property] of properties) {
      const own = comment(property);
      const { notes, text } = render(property, inner);
      lines.push(...[...own, ...notes].map((line) => `${inner}${line}`));
      lines.push(`${inner}${name}: ${text},`);
    }
    return { notes: [], text: `{\n${lines.join("\n")}\n${indent}}` };
  };
  return render(schema, "").text;
}

const shapes = new WeakMap<SchemaNode, string>();

/** The instructions for a plain JSON answer: its shape first, as a tool would be, then the rules. */
function jsonInstructions(form: AnswerForm, instructions: string): string {
  let shape = shapes.get(form.schema);
  if (shape === undefined) {
    shape = describeShape(form.schema);
    shapes.set(form.schema, shape);
  }
  return `Your whole reply is one JSON object of this shape, with every key present and null where there's nothing to say:\n${shape}\n\n${instructions.replace(form.wording.tool, form.wording.json)}`;
}

// ─── The repair ───────────────────────────────────────────────────────────────────────────────

/** What the repair did within one item of a list, so a misplaced value isn't lost quietly. */
interface RepairNotes {
  /** Fields that are null, or were left out and may be. */
  readonly empty: Set<string>;
  /** Unknown fields that held something. */
  readonly dropped: Set<string>;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const mayBeNull = (node: SchemaNode): boolean =>
  node.type === "null" ||
  (Array.isArray(node.type) && node.type.includes("null")) ||
  (Array.isArray(node.anyOf) && (node.anyOf as SchemaNode[]).some(mayBeNull));

const isBlank = (value: unknown): boolean =>
  value === null || value === undefined || (typeof value === "string" && value.trim() === "");

/**
 * Whether an object that could have been `null` says no more than `null` would: a field with no
 * value (`{ value: null, quote: "…" }`), or a record with no name (`{ quote: null, kind: "deal" }`).
 * An empty text beside a quote with words isn't one: it fits the schema, and `understand` flags it.
 */
function saysNothing(value: Record<string, unknown>, node: SchemaNode): boolean {
  const properties = propertiesOf(node);
  const known = new Set(properties.map(([name]) => name));
  if (Object.entries(value).some(([name, extra]) => !known.has(name) && !isBlank(extra)))
    return false;
  const held = properties.find(([name]) => name === "value")?.[1];
  // A record nobody named: what kind it is says nothing on its own.
  if (held === undefined)
    return properties.every(
      ([name, property]) => property.enum !== undefined || value[name] == null,
    );
  return (
    value.value == null ||
    (isBlank(value.value) && (held.type === "number" || isBlank(value.quote)))
  );
}

/**
 * The answer with `null` for each field that may be null and was left out or says nothing, and
 * without the fields the schema doesn't have. Nothing else changes, and no value is made up.
 * Undefined, so the model is asked again, when that would lose something: a dropped field held a
 * value and the same item's field of that name is empty, nothing is left beside the words an
 * emptied field quoted, or an empty answer came with its citations.
 */
export function repaired(input: unknown, schema: SchemaNode): unknown {
  let lost = false;
  const scoped = (value: unknown, node: SchemaNode): unknown => {
    const notes: RepairNotes = { empty: new Set(), dropped: new Set() };
    const out = walk(value, node, notes);
    if ([...notes.dropped].some((name) => notes.empty.has(name))) lost = true;
    return out;
  };
  const walk = (value: unknown, node: SchemaNode, notes: RepairNotes): unknown => {
    if (Array.isArray(node.anyOf)) {
      const branch = branchFor(value, node.anyOf as SchemaNode[]);
      if (branch === undefined || !isObject(value)) return value;
      const out = walk(value, branch, notes) as Record<string, unknown>;
      return mayBeNull(node) && saysNothing({ ...value, ...out }, branch) ? null : out;
    }
    if (node.type === "array") {
      return Array.isArray(value)
        ? value.map((item) => scoped(item, (node.items ?? {}) as SchemaNode))
        : value;
    }
    if (node.type !== "object") return mayBeNull(node) && isBlank(value) ? null : value;
    if (!isObject(value)) return value;
    const out: Record<string, unknown> = {};
    const properties = propertiesOf(node);
    let words = false;
    let text = false;
    for (const [name, property] of properties) {
      const missing = !Object.hasOwn(value, name) || value[name] === undefined;
      if (missing && !mayBeNull(property)) continue;
      const kept = missing ? null : walk(value[name], property, notes);
      if (kept === null) {
        notes.empty.add(name);
        const given = value[name];
        words ||= isObject(given) && !isBlank(given.quote);
        text ||= Array.isArray(property.type) && given !== null;
      }
      out[name] = kept;
    }
    const left = Object.values(out);
    if (words && left.every((kept) => kept === null)) lost = true;
    if (text && left.some((kept) => Array.isArray(kept) && kept.length > 0)) lost = true;
    const known = new Set(properties.map(([name]) => name));
    for (const [name, extra] of Object.entries(value)) {
      if (!known.has(name) && extra !== null && extra !== undefined) notes.dropped.add(name);
    }
    return out;
  };
  const out = scoped(input, schema);
  return lost ? undefined : out;
}

/** The union branch an object belongs to: the only object one, or the one its literals match. */
function branchFor(value: unknown, branches: readonly SchemaNode[]): SchemaNode | undefined {
  if (!isObject(value)) return undefined;
  const objects = branches.filter((branch) => branch.type === "object");
  if (objects.length === 1) return objects[0];
  return objects.find((branch) =>
    propertiesOf(branch).some(
      ([name, property]) => property.const !== undefined && property.const === value[name],
    ),
  );
}

/** Checks an answer with its Zod schema, repaired first when that's all it needs. */
export function parseAnswer<S extends z.ZodType>(
  checks: S,
  schema: SchemaNode,
  input: unknown,
  by: ModelRejection["by"],
): ParsedAnswer<z.output<S>> {
  const parsed = checks.safeParse(input);
  if (parsed.success) return { ok: true, value: parsed.data };
  const fixed = checks.safeParse(repaired(input, schema));
  if (fixed.success) return { ok: true, value: fixed.data };
  return {
    ok: false,
    problems: describeIssues(parsed.error),
    rejections: rejectionsOf(parsed.error, 1, by),
  };
}
