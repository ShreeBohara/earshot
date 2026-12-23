// The memory reader's call (Phase 7 WP1; ADR 0057): one `submit_answer` answer from the
// device's chosen provider, through the same adapters as extraction and the recap, on the key passed for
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
import { type AnswerForm, askModel, parseAnswer } from "../ask";
import {
  classifyCallError,
  ExtractionError,
  type ExtractionFailure,
  extractionError,
} from "../errors";
import { ADAPTERS, type ExtractorOptions, LLM_MODELS } from "../extractor";
import { providerEndpoint } from "../gateway";
import { findLlmPrice, LLM_PRICES, type LlmPriceRow } from "../prices";
import { type TokenUsage, ZERO_USAGE } from "../usage";
import { ABSTAINED, type AnswerTrace, type CheckedAnswer, checkAnswer } from "./checks";
import { ASK_FOR_ANSWER, buildMemoryPrompt, type MemoryPrompt } from "./prompt";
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
 * hidden reasoning that bills as output (about 400). Groq counts all of it against the minute with
 * the prompt, and refuses a request too big for one, so `MEMORY_CONTEXT_BUDGET_TOKENS` leaves it
 * free (ADR-0069).
 */
export const MEMORY_MAX_OUTPUT_TOKENS = 2_048;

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
  readonly attempts: number;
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

const FORM: AnswerForm = {
  name: SUBMIT_ANSWER,
  description: SUBMIT_ANSWER_DESCRIPTION,
  schema: SUBMIT_ANSWER_JSON_SCHEMA,
  wording: ASK_FOR_ANSWER,
  noCall: `the reply had no ${SUBMIT_ANSWER} call; call it, with answer null to abstain`,
  truncated: "the output was cut off at the token limit; answer briefly",
};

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
      const answer = await askModel({
        form: FORM,
        provider,
        model: languageModel,
        strictTool: adapter.strict,
        jsonOptions: adapter.jsonOptions,
        providerOptions: adapter.providerOptions,
        room: { first: MEMORY_MAX_OUTPUT_TOKENS, cutOff: MEMORY_MAX_OUTPUT_TOKENS },
        instructions: input.prompt.instructions,
        prompt: input.prompt.prompt,
        price,
        signal: input.signal,
        now,
        // One call: a second one is ignored.
        parse: ([first], by) =>
          parseAnswer(submitAnswerInput, SUBMIT_ANSWER_JSON_SCHEMA, first, by),
      });
      return {
        output: answer.value,
        usage: answer.usage,
        costUsd: answer.costUsd,
        attempts: answer.attempts,
        latencyMs: answer.latencyMs,
      };
    },
  };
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
