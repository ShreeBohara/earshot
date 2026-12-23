// The ProposalExtractor and its two adapters on AI SDK 7 (Phase 3 spec, WP5 steps 2–4).
//
// Both adapters share one loop (`./ask.ts`): build the prompt, ask for `submit_proposals`'s input
// (Anthropic as a forced strict call, Groq as a strict JSON answer; ADR-0066), validate it with
// Zod, and on a validation failure try once more with the problems listed. Strict decoding makes
// that rare, but the semantic checks (dates, lengths) can still fail.
//
// The provider is built inside `extract()`, from the key passed for that one call, and dropped
// when the call returns. Nothing in this module keeps a key.
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGroq } from "@ai-sdk/groq";
import type { LlmProvider, ModelRejection, UtteranceFinalV2 } from "@earshot/core";
import type { generateText, LanguageModel } from "ai";
import {
  type AnswerForm,
  type AskProgress,
  askModel,
  type OutputRoom,
  type ParsedAnswer,
  parseAnswer,
} from "./ask";
import { classifyCallError, extractionError } from "./errors";
import { type AiGatewayConfig, providerEndpoint } from "./gateway";
import { findLlmPrice, LLM_PRICES, type LlmPriceRow, type LlmPriceTable } from "./prices";
import { ASK_FOR_PROPOSALS, buildPrompt } from "./prompt";
import {
  SUBMIT_PROPOSALS,
  SUBMIT_PROPOSALS_DESCRIPTION,
  SUBMIT_PROPOSALS_JSON_SCHEMA,
  type SubmitProposalsInput,
  submitProposalsInput,
  type ToolProposal,
} from "./schema";
import type { TokenUsage } from "./usage";

/** The model each provider's adapter runs (spec Appendix A). */
export const LLM_MODELS = {
  anthropic: "claude-haiku-5-5",
  groq: "openai/gpt-oss-120b",
} as const satisfies Record<LlmProvider, string>;

export interface ExtractInput {
  /** The turn's final utterances from the biased witness, in order. At least one. */
  readonly utterances: readonly UtteranceFinalV2[];
  /** When the call happened (ISO 8601): the session's start. Relative dates resolve against it. */
  readonly callTime: string;
  /** The rep's IANA time zone. An unknown zone falls back to UTC. */
  readonly timeZone: string;
  /** The name of the account open in Earshot, which the prompt names on one line; or none. */
  readonly openAccount?: string | null;
  /** The user's LLM key, for this call only. Never stored, logged, or returned. */
  readonly apiKey: string;
  readonly signal: AbortSignal;
  /** What earlier runs for this turn learned; this run adds to it. Fresh when absent. */
  readonly progress?: AskProgress;
}

export interface ExtractResult {
  /**
   * The proposals as the model drafted them, validated: quoted fields and the words that named
   * each record. May be empty. `understand` turns them into `proposal.created` v2 payloads.
   */
  readonly drafts: readonly ToolProposal[];
  /** Tokens over every call this extraction made. */
  readonly usage: TokenUsage;
  /** What those calls cost, priced per call from the extractor's price table. */
  readonly costUsd: number;
  /** Requests made: 2 when the first output failed validation and the retry passed. */
  readonly attempts: number;
  /** Time spent waiting on the LLM, summed over the calls. */
  readonly latencyMs: number;
  /** Why the first output was rejected, when it was: the field and the rule, never any words. */
  readonly rejections?: readonly ModelRejection[];
}

export interface ProposalExtractor {
  readonly provider: LlmProvider;
  readonly model: string;
  /** The price row its costs come from, and the table's date for `usage.recorded`. */
  readonly price: LlmPriceRow;
  readonly priceTable: string;
  /**
   * Drafts the turn's proposals. Throws `ExtractionError` for every provider or validation
   * failure, carrying the attempts, latency, usage, and cost so far.
   */
  extract(input: ExtractInput): Promise<ExtractResult>;
}

export interface ExtractorOptions {
  readonly provider: LlmProvider;
  /** Must be the provider's model in `LLM_MODELS`; other models have no price row. */
  readonly model?: string;
  /** The `fetch` the provider uses: a cassette in tests and evals, the global one otherwise. */
  readonly fetch?: typeof fetch;
  /** Route through Cloudflare AI Gateway (see `aiGatewayFromEnv`). Direct when absent. */
  readonly gateway?: AiGatewayConfig | null;
  /** The price table. Defaults to `LLM_PRICES`. */
  readonly prices?: LlmPriceTable;
  /** The clock for `latencyMs`. */
  readonly now?: () => number;
  /**
   * Marks the stable prefix for Anthropic's prompt cache: the tool definition, which every call
   * sends unchanged, and the system prompt, which stays the same through a session (the call time
   * and the open account). Neither marker changes a word the model sees. Off by default:
   * production doesn't cache yet (spec §8 keeps it as a latency lever), and the committed
   * cassettes key on requests without the markers. The live smoke eval turns it on (Phase 4 WP11;
   * ADR-0031). Groq ignores it.
   */
  readonly promptCache?: boolean;
}

/** Anthropic's 5-minute cache breakpoint, as AI SDK provider options. */
const EPHEMERAL_CACHE = { anthropic: { cacheControl: { type: "ephemeral" } } } as const;

export interface ProviderCall {
  readonly apiKey: string;
  readonly baseURL: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly fetch: typeof fetch | undefined;
}

/** What differs between the two providers. */
export interface Adapter {
  createModel(call: ProviderCall, model: string): LanguageModel;
  /** Anthropic's strict tool use, for the recap and the memory reader; Groq has none for tools. */
  readonly strict: boolean;
  /** Groq's strict structured output, which it's asked for instead of the tool (ADR-0066). */
  readonly jsonOptions?: Adapter["providerOptions"];
  readonly providerOptions: NonNullable<Parameters<typeof generateText>[0]["providerOptions"]>;
}

/**
 * Room for a turn's answer, and on Groq for the hidden reasoning that bills as output.
 *
 * Groq holds the whole allowance against the tokens a minute (8,000 on the free plan) before it
 * starts a request, so what an answer doesn't use is a wait: 1,000 tokens are 7.5 s. The longest
 * answer in the 200 debriefs is 601 characters, 241 tokens at a careful 2.5 characters each. Half
 * again for longer wording, 50 for framing, 400 for reasoning, and a quarter on top is 1,014 (the
 * smoke eval's own margins). An answer that's cut off is asked for again with 3,072 (ADR-0068).
 */
export const EXTRACTION_OUTPUT_TOKENS: Readonly<Record<LlmProvider, OutputRoom>> = {
  anthropic: { first: 4_096, cutOff: 4_096 },
  groq: { first: 1_024, cutOff: 3_072 },
};

/** Each provider's adapter: the extractor's, and the recap's (`./recap/run.ts`) too. */
export const ADAPTERS: Readonly<Record<LlmProvider, Adapter>> = {
  anthropic: {
    createModel: ({ apiKey, baseURL, headers, fetch }, model) =>
      createAnthropic({ apiKey, baseURL, headers: { ...headers }, fetch })(model),
    strict: true,
    // At most one tool_use block, so a forced call is exactly one call. Haiku 5.5 skips thinking
    // on a forced tool call, and takes no temperature, so neither is set.
    providerOptions: { anthropic: { disableParallelToolUse: true } },
  },
  groq: {
    createModel: ({ apiKey, baseURL, headers, fetch }, model) =>
      createGroq({ apiKey, baseURL, headers: { ...headers }, fetch })(model),
    strict: false,
    // gpt-oss always reasons; "low" is the least @ai-sdk/groq offers it (sent as reasoning_effort).
    providerOptions: { groq: { reasoningEffort: "low" } },
    jsonOptions: {
      groq: { reasoningEffort: "low", structuredOutputs: true, strictJsonSchema: true },
    },
  },
};

const PROPOSALS_FORM: AnswerForm = {
  name: SUBMIT_PROPOSALS,
  description: SUBMIT_PROPOSALS_DESCRIPTION,
  schema: SUBMIT_PROPOSALS_JSON_SCHEMA,
  wording: ASK_FOR_PROPOSALS,
  noCall: `the reply had no ${SUBMIT_PROPOSALS} call; call it, with an empty list if needed`,
  truncated: "the output was cut off at the token limit; submit fewer or shorter proposals",
};

export function createProposalExtractor(options: ExtractorOptions): ProposalExtractor {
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
  const cache = options.promptCache === true && provider === "anthropic";

  return {
    provider,
    model,
    price,
    priceTable: table.date,
    async extract(input) {
      if (input.utterances.length === 0)
        throw new RangeError("a turn needs at least one utterance");
      const prompt = buildPrompt(input);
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
        form: PROPOSALS_FORM,
        provider,
        model: languageModel,
        // Never strict: Claude 5.5 takes at most 16 union types in strict schemas, and this one has
        // more, so it would refuse every request (ADR-0025). `parseProposals` does the checking.
        strictTool: false,
        jsonOptions: adapter.jsonOptions,
        providerOptions: adapter.providerOptions,
        // With the cache on, the system prompt is the second breakpoint: the session's later calls,
        // a retry's included, read the tools and it back.
        cache: cache ? EPHEMERAL_CACHE : undefined,
        room: EXTRACTION_OUTPUT_TOKENS[provider],
        instructions: prompt.instructions,
        prompt: prompt.transcript,
        price,
        signal: input.signal,
        now,
        parse: parseProposals,
        progress: input.progress,
      });
      return {
        drafts: answer.value.proposals,
        usage: answer.usage,
        costUsd: answer.costUsd,
        attempts: answer.attempts,
        latencyMs: answer.latencyMs,
        ...(answer.rejections.length > 0 ? { rejections: answer.rejections } : {}),
      };
    },
  };
}

const checkProposals = (input: unknown, by: ModelRejection["by"]) =>
  parseAnswer(submitProposalsInput, SUBMIT_PROPOSALS_JSON_SCHEMA, input, by);

/** Several calls (Anthropic can make them, in principle) are merged in order. */
function parseProposals(
  inputs: readonly unknown[],
  by: ModelRejection["by"],
): ParsedAnswer<SubmitProposalsInput> {
  const merged: ToolProposal[] = [];
  for (const input of inputs) {
    const parsed = checkProposals(input, by);
    if (!parsed.ok) return parsed;
    merged.push(...parsed.value.proposals);
  }
  // Each call passed alone; together they must still be within the per-turn limit.
  return checkProposals({ proposals: merged }, by);
}
