// The memory reader's test seams (Phase 7 WP1; ADR 0057), for tests and evals. Production code must
// not import them.
//
// - `recordMemory` runs a question through the real adapter and `answerQuestion` with a scripted
//   `fetch`, recording each request exactly as the adapter sends it: the memory eval's cassettes
//   are built this way (`@earshot/evals`, v1's 200 questions).
// - `scriptedMemoryFetch` is a stand-in model for runtime tests, whose questions differ in each
//   test, so no request-keyed cassette could answer them all. It answers any `submit_answer`
//   request from the turns in that request: the sentence that shares the most words with the
//   question (the latest on a tie), quoted from its turn. Its answers pass the checks in code, as a
//   well-behaved model's would; `mode` makes it misbehave on purpose.
import type { LlmProvider } from "@earshot/core";
import type { TimelineSource } from "@earshot/understanding/timeline";
import { answerQuestion, type MemoryAnswer } from "../memory/run";
import {
  MAX_MEMORY_ANSWER_CHARS,
  MAX_MEMORY_QUOTE_CHARS,
  SUBMIT_ANSWER,
  type SubmitAnswerInput,
} from "../memory/schema";
import {
  type Cassette,
  type CassetteInteraction,
  type FetchInput,
  readCassetteRequest,
} from "./cassette";
import { abortableDelay, readPrompt } from "./recap";
import {
  anthropicError,
  anthropicToolUse,
  groqError,
  groqToolCall,
  SCENARIO_API_KEY,
  type ScriptedResponse,
  type Tokens,
} from "./scenarios";

/** A question as `answerQuestion` takes it, without the provider, key, and fetch. */
export interface MemoryScenarioInput {
  readonly sources: readonly TimelineSource[];
  readonly accountId: string;
  readonly accountName?: string;
  readonly asOf: string;
  readonly question: string;
}

export interface MemoryScenario {
  /** The cassette's name, unique per provider. */
  readonly name: string;
  readonly description: string;
  readonly provider: LlmProvider;
  readonly input: MemoryScenarioInput;
  /** The responses, in the order the adapter's requests get them. */
  readonly responses: readonly ScriptedResponse[];
  /** What `answerQuestion` must make of them; recording fails otherwise. */
  readonly expect: {
    readonly status: "answered" | "abstained" | "failed";
    readonly attempts: number;
  };
}

/** The model's answer to a memory request, in the provider's wire format. */
export function memoryResponse(
  provider: LlmProvider,
  input: unknown,
  tokens: Tokens,
  id: string,
): ScriptedResponse {
  return provider === "anthropic"
    ? anthropicToolUse(input, { input: tokens.input, output: tokens.output }, id, SUBMIT_ANSWER)
    : groqToolCall(
        input,
        {
          input: tokens.input,
          output: tokens.output + (tokens.reasoning ?? 0),
          reasoning: tokens.reasoning ?? 0,
        },
        id,
        SUBMIT_ANSWER,
      );
}

/**
 * Plausible token counts for a memory call, not measurements: the prompt's characters ÷ 4 plus
 * the tool definition, an answer's worth of output, and on Groq some reasoning.
 */
export function memoryTokens(promptChars: number, output: SubmitAnswerInput): Tokens {
  const quoted = output.citations.reduce((sum, citation) => sum + citation.quote.length, 0);
  return {
    input: Math.ceil(promptChars / 4) + 350,
    output:
      40 + Math.ceil(((output.answer?.length ?? 4) + quoted) / 4) + 12 * output.citations.length,
    reasoning: 150,
  };
}

/** What a recorded run came to: answered, abstained, or failed (no answer). */
export function memoryStatus(result: MemoryAnswer): MemoryScenario["expect"]["status"] {
  return result.answer?.status ?? "failed";
}

/**
 * Runs one memory scenario and returns its cassette and the result. Throws if the run doesn't
 * match the scenario, so a generator can't record a cassette that replays differently.
 */
export async function recordMemory(
  scenario: MemoryScenario,
): Promise<{ readonly cassette: Cassette; readonly result: MemoryAnswer }> {
  const interactions: CassetteInteraction[] = [];
  let next = 0;
  const scripted = async (input: FetchInput, init?: RequestInit) => {
    const request = await readCassetteRequest(input, init);
    const response = scenario.responses[next++];
    if (!response) {
      throw new Error(`${scenario.provider}/${scenario.name} sent more requests than scripted`);
    }
    const recorded = {
      status: response.status,
      headers: response.headers ?? {},
      body: response.body,
    };
    interactions.push({
      key: request.key,
      request: { method: request.method, path: request.path, excerpt: request.excerpt },
      response: recorded,
    });
    const body = typeof recorded.body === "string" ? recorded.body : JSON.stringify(recorded.body);
    return new Response(body, { status: recorded.status, headers: new Headers(recorded.headers) });
  };
  const result = await answerQuestion({
    ...scenario.input,
    provider: scenario.provider,
    apiKey: SCENARIO_API_KEY,
    fetch: scripted as typeof fetch,
    signal: new AbortController().signal,
    now: () => 0,
  });
  const label = `${scenario.provider}/${scenario.name}`;
  if (next !== scenario.responses.length) {
    throw new Error(`${label} used ${next} of ${scenario.responses.length} scripted responses`);
  }
  const status = memoryStatus(result);
  if (status !== scenario.expect.status) {
    throw new Error(`${label} ended ${status}, not ${scenario.expect.status}`);
  }
  if (result.attempts !== scenario.expect.attempts) {
    throw new Error(`${label} made ${result.attempts} attempts, not ${scenario.expect.attempts}`);
  }
  return {
    cassette: { name: scenario.name, description: scenario.description, interactions },
    result,
  };
}

// ─── The scripted memory model ────────────────────────────────────────────────────────────────

/**
 * How the scripted model behaves:
 * - `answer`: cites the turn that best matches the question, quoting its sentence;
 * - `abstain`: answers null, with no citations;
 * - `unlocatable`: the same answer, quoting words its turn doesn't hold (dropped, so abstained);
 * - `unknown_turn`: the same answer, citing a label the prompt didn't have (dropped, so abstained);
 * - `invalid`: an empty answer, so validation fails twice;
 * - `error`: HTTP 500 to every request;
 * - `rate_limited`: HTTP 429, with a `retry-after` of a minute;
 * - `slow`: answers well, after `delayMs` (abortably): past the deadline, a timeout.
 */
export type ScriptedMemoryMode =
  | "answer"
  | "abstain"
  | "unlocatable"
  | "unknown_turn"
  | "invalid"
  | "error"
  | "rate_limited"
  | "slow";

export interface ScriptedMemoryOptions {
  readonly provider: LlmProvider;
  readonly mode?: ScriptedMemoryMode;
  /** For `slow`: how long to wait before answering. 30 s by default, past the 20 s deadline. */
  readonly delayMs?: number;
}

export interface ScriptedMemoryFetch {
  (input: FetchInput, init?: RequestInit): Promise<Response>;
  /** Requests answered so far. */
  readonly requests: number;
}

/** A turn as the prompt shows it: `T3 · Monday 2027-01-04 18:00 UTC`, then its text. */
interface PromptTurnText {
  readonly label: string;
  readonly text: string;
}

const isDigit = (code: number) => code >= 48 && code <= 57;

/** The label of a turn's header line (`T3 · …`), or null for any other line. */
function headerLabel(line: string): string | null {
  if (line.charAt(0) !== "T") return null;
  let end = 1;
  while (end < line.length && isDigit(line.charCodeAt(end))) end++;
  return end > 1 && line.startsWith(" · ", end) ? line.slice(0, end) : null;
}

/** The labelled turns and the question in a memory prompt's user message. */
export function readMemoryPrompt(user: string): {
  readonly turns: readonly PromptTurnText[];
  readonly question: string;
} {
  const lines = user.split("\n");
  const turns: PromptTurnText[] = [];
  let question = "";
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const label = headerLabel(line);
    if (label) {
      turns.push({ label, text: lines[index + 1] ?? "" });
      index++;
    } else if (line.startsWith("Question: ")) {
      question = line.slice("Question: ".length);
    }
  }
  return { turns, question };
}

/** Words too common to match a question on. */
const COMMON = new Set([
  "about",
  "and",
  "are",
  "did",
  "does",
  "for",
  "from",
  "how",
  "many",
  "much",
  "the",
  "that",
  "their",
  "this",
  "was",
  "were",
  "what",
  "when",
  "which",
  "who",
  "with",
]);

/** Lowercase words of three letters or more, without the common ones. */
function keywords(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.filter((word) => word.length >= 3 && !COMMON.has(word)));
}

const isStop = (code: number) => code === 46 || code === 33 || code === 63;
const isSpace = (code: number) => code === 32 || code === 9 || code === 10 || code === 13;

/** A text's sentences, each with its final stops: split after a stop and a space. */
function sentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (isStop(text.charCodeAt(i)) && (i + 1 === text.length || isSpace(text.charCodeAt(i + 1)))) {
      out.push(text.slice(start, i + 1).trim());
      start = i + 1;
    }
  }
  const rest = text.slice(start).trim();
  if (rest !== "") out.push(rest);
  return out.filter((sentence) => sentence !== "");
}

/** The scripted model's answer to a memory prompt. */
export function scriptedMemoryInput(
  turns: readonly PromptTurnText[],
  question: string,
  mode: ScriptedMemoryMode = "answer",
): SubmitAnswerInput {
  if (mode === "invalid") return { answer: "", citations: [] };
  if (mode === "abstain") return { answer: null, citations: [] };
  const wanted = keywords(question);
  let best: { label: string; sentence: string; score: number } | null = null;
  for (const turn of turns) {
    for (const sentence of sentences(turn.text)) {
      const words = keywords(sentence);
      let score = 0;
      for (const word of wanted) if (words.has(word)) score++;
      if (score > 0 && score >= (best?.score ?? 0)) best = { label: turn.label, sentence, score };
    }
  }
  if (!best) return { answer: null, citations: [] };
  const answer = best.sentence.slice(0, MAX_MEMORY_ANSWER_CHARS);
  const quote =
    mode === "unlocatable"
      ? "words this turn never held, quoted all the same"
      : best.sentence.slice(0, MAX_MEMORY_QUOTE_CHARS);
  const turn = mode === "unknown_turn" ? `T${turns.length + 1}` : best.label;
  return { answer, citations: [{ turn, quote }] };
}

/** A `fetch` that answers memory requests as `ScriptedMemoryOptions` say; nothing reaches a network. */
export function scriptedMemoryFetch(options: ScriptedMemoryOptions): ScriptedMemoryFetch {
  const mode = options.mode ?? "answer";
  let requests = 0;
  const answer = async (input: FetchInput, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const signal = init?.signal ?? request.signal;
    const body = JSON.parse(await request.text()) as Record<string, unknown>;
    requests += 1;
    const respond = (scripted: ScriptedResponse) =>
      new Response(
        typeof scripted.body === "string" ? scripted.body : JSON.stringify(scripted.body),
        { status: scripted.status, headers: new Headers(scripted.headers ?? {}) },
      );
    if (mode === "error") {
      return respond(
        options.provider === "anthropic"
          ? anthropicError(500, "api_error", "Internal server error")
          : groqError(500, { message: "Internal server error", type: "internal_server_error" }),
      );
    }
    if (mode === "rate_limited") {
      const headers = { "retry-after": "60" };
      return respond(
        options.provider === "anthropic"
          ? anthropicError(429, "rate_limit_error", "Rate limited", headers)
          : groqError(429, { message: "Rate limited", type: "rate_limit_exceeded" }, headers),
      );
    }
    if (mode === "slow") await abortableDelay(options.delayMs ?? 30_000, signal);
    const prompt = readPrompt(body);
    const { turns, question } = readMemoryPrompt(prompt.user);
    const output = scriptedMemoryInput(turns, question, mode);
    const tokens = memoryTokens(prompt.system.length + prompt.user.length, output);
    return respond(memoryResponse(options.provider, output, tokens, `memory_${requests}`));
  };
  return Object.defineProperties(answer, {
    requests: { get: () => requests },
  }) as ScriptedMemoryFetch;
}
