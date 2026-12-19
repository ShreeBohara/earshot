// The memory reader's call (Phase 7 WP1; ADR 0057): one forced `submit_answer` on the device's
// chosen provider, through the same adapters as extraction and the recap, on the key passed for
// that call, then the checks in code (`./checks.ts`), priced from the price table.
//
// - `createMemoryReader` builds the provider for each call from the key passed for that call, and
//   drops it when the call returns, as the recapper does. Nothing here keeps a key.
// - `answerQuestion` composes the context selection, the prompt, the call and the checks. It never
//   throws for a provider or validation failure: that is a result with `failure` set and no
//   answer. An invalid tool call is retried once; nothing else is, and nothing waits past the
//   deadline.
// - An account with no turns by the question's instant abstains without a call.
import type { LlmProvider } from "@earshot/core";
import type { TimelineSource } from "@earshot/understanding/timeline";
import {
  APICallError,
  generateText,
  type JSONSchema7,
  jsonSchema,
  ToolChoiceViolationError,
  tool,
} from "ai";
import {
  type CallFailure,
  classifyCallError,
  ExtractionError,
  type ExtractionFailure,
  extractionError,
} from "../errors";
import { ADAPTERS, type ExtractorOptions, LLM_MODELS } from "../extractor";
import { providerEndpoint } from "../gateway";
import { findLlmPrice, LLM_PRICES, type LlmPriceRow, llmCostUsd, roundUsd } from "../prices";
import { describeIssues } from "../schema";
import { addUsage, fromSdkUsage, type TokenUsage, ZERO_USAGE } from "../usage";
import { ABSTAINED, type AnswerTrace, type CheckedAnswer, checkAnswer } from "./checks";
import { buildMemoryPrompt, type MemoryPrompt, withMemoryFeedback } from "./prompt";
import {
  SUBMIT_ANSWER,
  SUBMIT_ANSWER_DESCRIPTION,
  SUBMIT_ANSWER_JSON_SCHEMA,
  type SubmitAnswerInput,
  submitAnswerInput,
} from "./schema";
import { type ContextSelection, selectContext } from "./select";

/** A question's deadline: no attempt starts or waits past it. */
export const MEMORY_DEADLINE_MS = 20_000;

/**
 * Room for the tool call: a short answer and a few quotes (about 150 tokens), and on Groq the
 * hidden reasoning that bills as output. The recap's room.
 */
export const MEMORY_MAX_OUTPUT_TOKENS: Readonly<Record<LlmProvider, number>> = {
  anthropic: 2_048,
  groq: 4_096,
};

/** The longest question the reader takes. */
export const MAX_MEMORY_QUESTION_CHARS = 2_000;

export interface MemoryCallInput {
  readonly prompt: MemoryPrompt;
  /** For this call only. Never stored, logged, or returned. */
  readonly apiKey: string;
  readonly signal: AbortSignal;
}

export interface MemoryCall {
  /** The model's tool input, validated. */
  readonly output: SubmitAnswerInput;
  readonly usage: TokenUsage;
  readonly costUsd: number;
  readonly attempts: 1 | 2;
  readonly latencyMs: number;
}

export interface MemoryReader {
  readonly provider: LlmProvider;
  readonly model: string;
  readonly price: LlmPriceRow;
  readonly priceTable: string;
  /**
   * One call, and one retry if its output fails validation. Throws `ExtractionError` (the shared
   * LLM call failure, fixed codes only) for every provider or validation failure, carrying the
   * attempts, latency, usage, and cost so far.
   */
  ask(input: MemoryCallInput): Promise<MemoryCall>;
}

export type MemoryReaderOptions = Pick<
  ExtractorOptions,
  "provider" | "model" | "fetch" | "gateway" | "prices" | "now"
>;

type AttemptOutcome =
  | { readonly kind: "valid"; readonly input: SubmitAnswerInput }
  | { readonly kind: "invalid"; readonly problems: readonly string[] }
  | { readonly kind: "refused" };

const REFUSED: CallFailure = { code: "refused", retryable: false, detail: "content_filter" };
const UNEXPECTED: CallFailure = { code: "provider_error", retryable: false, detail: "unexpected" };
const NO_CALL = `the reply had no ${SUBMIT_ANSWER} call; call it, with answer null to abstain`;
const NOT_JSON = `the ${SUBMIT_ANSWER} arguments weren't valid JSON`;
const TRUNCATED = "the output was cut off at the token limit; answer briefly";

/** Throws a RangeError for a model the package has no adapter or price for. */
export function createMemoryReader(options: MemoryReaderOptions): MemoryReader {
  const provider = options.provider;
  const model = options.model ?? LLM_MODELS[provider];
  if (model !== LLM_MODELS[provider]) {
    throw new RangeError(`unsupported ${provider} model; use ${LLM_MODELS[provider]}`);
  }
  const table = options.prices ?? LLM_PRICES;
  const price = findLlmPrice(table, provider, model);
  if (!price) throw new RangeError(`no price for ${provider} ${model} in the ${table.date} table`);
  const adapter = ADAPTERS[provider];
  const endpoint = providerEndpoint(provider, options.gateway);
  const now = options.now ?? Date.now;
  const submit = tool({
    description: SUBMIT_ANSWER_DESCRIPTION,
    // No `validate`: every check runs below with Zod, and in `checkAnswer` after it.
    inputSchema: jsonSchema(SUBMIT_ANSWER_JSON_SCHEMA as JSONSchema7),
    ...(adapter.strict ? { strict: true } : {}),
  });

  return {
    provider,
    model,
    price,
    priceTable: table.date,
    async ask(input) {
      if (input.signal.aborted) {
        throw extractionError(classifyCallError(input.signal.reason, input.signal, now()), {
          attempts: 0,
          latencyMs: 0,
        });
      }
      if (typeof input.apiKey !== "string" || input.apiKey.trim() === "") {
        throw extractionError(
          { code: "key_rejected", retryable: false, detail: "empty_key" },
          { attempts: 0, latencyMs: 0 },
        );
      }
      const languageModel = adapter.createModel(
        {
          apiKey: input.apiKey,
          baseURL: endpoint.baseURL,
          headers: endpoint.headers,
          fetch: options.fetch,
        },
        model,
      );
      let usage = ZERO_USAGE;
      let costUsd = 0;
      let latencyMs = 0;
      let problems: readonly string[] | undefined;
      for (const attempt of [1, 2] as const) {
        const started = now();
        let callUsage: TokenUsage | undefined;
        let outcome: AttemptOutcome | undefined;
        let failure: CallFailure | undefined;
        try {
          const result = await generateText({
            model: languageModel,
            instructions: input.prompt.instructions,
            messages: [
              {
                role: "user",
                content: problems
                  ? withMemoryFeedback(input.prompt.prompt, problems)
                  : input.prompt.prompt,
              },
            ],
            tools: { [SUBMIT_ANSWER]: submit },
            toolChoice: { type: "tool", toolName: SUBMIT_ANSWER },
            maxRetries: 0,
            maxOutputTokens: MEMORY_MAX_OUTPUT_TOKENS[provider],
            abortSignal: input.signal,
            providerOptions: adapter.providerOptions,
            onLanguageModelCallEnd: (event) => {
              callUsage = fromSdkUsage(event.usage);
            },
          });
          callUsage ??= fromSdkUsage(result.usage);
          outcome = readOutput(result.content, result.finishReason);
        } catch (error) {
          outcome =
            unansweredToolChoice(error) ??
            (provider === "groq" ? groqRejectedToolCall(error) : undefined);
          if (outcome === undefined) failure = classifyCallError(error, input.signal, now());
        }
        latencyMs += now() - started;
        if (callUsage) {
          usage = addUsage(usage, callUsage);
          costUsd = roundUsd(costUsd + llmCostUsd(callUsage, price));
        }
        if (failure || outcome === undefined) {
          throw extractionError(failure ?? UNEXPECTED, {
            attempts: attempt,
            latencyMs,
            usage,
            costUsd,
          });
        }
        if (outcome.kind === "refused") {
          throw extractionError(REFUSED, { attempts: attempt, latencyMs, usage, costUsd });
        }
        if (outcome.kind === "valid") {
          return {
            output: outcome.input,
            usage,
            costUsd,
            attempts: attempt,
            latencyMs: Math.round(latencyMs),
          };
        }
        problems = outcome.problems;
      }
      throw extractionError(
        { code: "invalid_output", retryable: false, detail: "validation_failed_twice" },
        { attempts: 2, latencyMs, usage, costUsd },
      );
    },
  };
}

interface ContentPartShape {
  readonly type: string;
  readonly toolName?: string;
  readonly input?: unknown;
}

/** The first `submit_answer` call in a response, validated. An answer is one call. */
function readOutput(content: readonly ContentPartShape[], finishReason: string): AttemptOutcome {
  const call = content.find((part) => part.type === "tool-call" && part.toolName === SUBMIT_ANSWER);
  if (!call) {
    if (finishReason === "content-filter") return { kind: "refused" };
    if (finishReason === "length") return { kind: "invalid", problems: [TRUNCATED] };
    return { kind: "invalid", problems: [NO_CALL] };
  }
  if (typeof call.input === "string") {
    return { kind: "invalid", problems: finishReason === "length" ? [TRUNCATED] : [NOT_JSON] };
  }
  return validate(call.input);
}

/** AI SDK 7 throws when a forced tool isn't called: a refusal, or invalid output to retry. */
function unansweredToolChoice(error: unknown): AttemptOutcome | undefined {
  if (!ToolChoiceViolationError.isInstance(error)) return undefined;
  if (error.finishReason === "content-filter") return { kind: "refused" };
  return { kind: "invalid", problems: [error.finishReason === "length" ? TRUNCATED : NO_CALL] };
}

function validate(input: unknown): AttemptOutcome {
  const parsed = submitAnswerInput.safeParse(input);
  return parsed.success
    ? { kind: "valid", input: parsed.data }
    : { kind: "invalid", problems: describeIssues(parsed.error) };
}

/** Groq's 400 `tool_use_failed` carries the model's arguments: invalid output, read back out. */
function groqRejectedToolCall(error: unknown): AttemptOutcome | undefined {
  if (!APICallError.isInstance(error) || error.statusCode !== 400) return undefined;
  let body: unknown;
  try {
    body = JSON.parse(error.responseBody ?? "");
  } catch {
    return undefined;
  }
  const failure = (body as { error?: { code?: unknown; failed_generation?: unknown } } | null)
    ?.error;
  if (failure?.code !== "tool_use_failed") return undefined;
  const generation = parseJson(failure.failed_generation);
  const call = Array.isArray(generation) ? generation[0] : generation;
  const args = (call as { arguments?: unknown } | null)?.arguments;
  const input = typeof args === "string" ? parseJson(args) : (args ?? call);
  if (input === undefined || input === null || typeof input !== "object") {
    return { kind: "invalid", problems: [`the ${SUBMIT_ANSWER} call didn't match its schema`] };
  }
  return validate(input);
}

function parseJson(text: unknown): unknown {
  if (typeof text !== "string") return text;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// ─── answerQuestion ───────────────────────────────────────────────────────────────────────────

export interface AnswerQuestionInput {
  /** Every turn the reader may see; it keeps the account's, recorded by `asOf`. */
  readonly sources: readonly TimelineSource[];
  readonly accountId: string;
  /** Shown to the model instead of the ID when given. */
  readonly accountName?: string | undefined;
  /** The question's instant, an ISO UTC timestamp. */
  readonly asOf: string;
  readonly question: string;
  readonly provider: LlmProvider;
  /** For this call only. Never stored, logged, or returned. */
  readonly apiKey: string;
  /** The provider's `fetch`: a cassette in tests and evals, the browser's direct one on a device. */
  readonly fetch?: typeof globalThis.fetch;
  /** Aborting it cancels the question. The deadline is `deadlineMs`. */
  readonly signal: AbortSignal;
  readonly model?: string;
  readonly prices?: MemoryReaderOptions["prices"];
  readonly now?: () => number;
  readonly deadlineMs?: number;
  /** The context budget in estimated tokens; `MEMORY_CONTEXT_BUDGET_TOKENS` by default. */
  readonly budgetTokens?: number;
}

export interface MemoryAnswerFailure {
  readonly code: ExtractionFailure;
  /** A short fixed identifier, never a message (`http_429`, `timeout`). */
  readonly detail: string;
  /** How long the provider asked to wait, when it did. */
  readonly retryAfterMs?: number;
}

export interface MemoryAnswer {
  readonly provider: LlmProvider;
  readonly model: string;
  /** The checked answer, or null when the call failed. */
  readonly answer: CheckedAnswer | null;
  /** What the checks did, or null when the call failed. */
  readonly trace: AnswerTrace | null;
  /** Why the call failed, as fixed codes; null when there's an answer. */
  readonly failure: MemoryAnswerFailure | null;
  /** What the model read: turns recorded by the instant, those selected, and whether they overflowed. */
  readonly context: {
    readonly eligible: number;
    readonly selected: number;
    readonly overflow: boolean;
  };
  readonly usage: TokenUsage;
  readonly costUsd: number;
  readonly priceTable: string;
  readonly attempts: number;
  readonly latencyMs: number;
}

/** What `prepareQuestion` needs: the question and the turns it may read. */
export type QuestionContextInput = Pick<
  AnswerQuestionInput,
  "sources" | "accountId" | "accountName" | "asOf" | "question" | "budgetTokens"
>;

export interface PreparedQuestion {
  /** The question, trimmed. */
  readonly question: string;
  readonly selection: ContextSelection;
  readonly prompt: MemoryPrompt;
}

/**
 * The context and the prompt `answerQuestion` sends for a question, with no call: for the evals'
 * cassettes and estimates, which must match the reader's requests exactly. Throws a RangeError for
 * an empty or overlong question.
 */
export function prepareQuestion(input: QuestionContextInput): PreparedQuestion {
  const question = input.question.trim();
  if (question === "") throw new RangeError("ask a question");
  if (question.length > MAX_MEMORY_QUESTION_CHARS) {
    throw new RangeError(`a question is at most ${MAX_MEMORY_QUESTION_CHARS} characters`);
  }
  const selection = selectContext({
    sources: input.sources,
    accountId: input.accountId,
    asOf: input.asOf,
    question,
    ...(input.budgetTokens === undefined ? {} : { budgetTokens: input.budgetTokens }),
  });
  const prompt = buildMemoryPrompt({
    accountId: input.accountId,
    accountName: input.accountName,
    asOf: input.asOf,
    question,
    turns: selection.turns,
  });
  return { question, selection, prompt };
}

/**
 * Answers a question about an account from its turns: selection, prompt, one forced call (and one
 * retry on invalid output), and the checks. Never throws for a provider or validation failure.
 * Throws a RangeError for an empty or overlong question, or a model with no adapter or price.
 */
export async function answerQuestion(input: AnswerQuestionInput): Promise<MemoryAnswer> {
  const { selection, prompt } = prepareQuestion(input);
  const reader = createMemoryReader({
    provider: input.provider,
    ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
    ...(input.prices === undefined ? {} : { prices: input.prices }),
    ...(input.now === undefined ? {} : { now: input.now }),
  });
  const base = {
    provider: reader.provider,
    model: reader.model,
    priceTable: reader.priceTable,
    context: {
      eligible: selection.eligible,
      selected: selection.turns.length,
      overflow: selection.overflow,
    },
  };
  if (selection.turns.length === 0) {
    return {
      ...base,
      answer: ABSTAINED,
      trace: { outcome: "no_turns", citations: [], values: [] },
      failure: null,
      usage: ZERO_USAGE,
      costUsd: 0,
      attempts: 0,
      latencyMs: 0,
    };
  }
  // The deadline aborts with a TimeoutError, which the call reports as a provider timeout; the
  // caller's abort keeps its own reason.
  const controller = new AbortController();
  const onAbort = () => controller.abort(input.signal.reason);
  if (input.signal.aborted) onAbort();
  else input.signal.addEventListener("abort", onAbort, { once: true });
  const deadline = setTimeout(
    () => controller.abort(new DOMException("question deadline passed", "TimeoutError")),
    input.deadlineMs ?? MEMORY_DEADLINE_MS,
  );
  try {
    const call = await reader.ask({ prompt, apiKey: input.apiKey, signal: controller.signal });
    const checked = checkAnswer({ output: call.output, turns: prompt.turns, asOf: input.asOf });
    return {
      ...base,
      answer: checked.answer,
      trace: checked.trace,
      failure: null,
      usage: call.usage,
      costUsd: call.costUsd,
      attempts: call.attempts,
      latencyMs: call.latencyMs,
    };
  } catch (error) {
    if (!(error instanceof ExtractionError)) throw error;
    return {
      ...base,
      answer: null,
      trace: null,
      failure: {
        code: error.code,
        detail: error.detail,
        ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
      },
      usage: error.usage,
      costUsd: error.costUsd,
      attempts: error.attempts,
      latencyMs: error.latencyMs,
    };
  } finally {
    clearTimeout(deadline);
    input.signal.removeEventListener("abort", onAbort);
  }
}
