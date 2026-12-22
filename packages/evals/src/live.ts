// The live eval's guards (spec WP11 step 8; ADR-0026's cost policy). Only `eval-live` spends
// money, and only when someone starts it. Before it starts, the budget guard estimates the run's spend
// from the fixtures' durations, the price table, and the provider pairs, and refuses to start
// above `EVAL_LIVE_BUDGET_USD`. While it runs, it leaves enough time between model calls for
// Groq's free plan, and opens at most 5 new AssemblyAI streams a minute, the free tier's limit.
import { priceLlm, priceStt } from "@earshot/voice/prices";

export interface ProviderModel {
  readonly provider: string;
  readonly model: string;
}

export interface LivePair {
  readonly stt: ProviderModel;
  readonly llm: ProviderModel;
}

/**
 * What a live run plays unless told otherwise: Deepgram Nova-3 with Groq, the pair the first real
 * test uses. AssemblyAI is out because its token endpoint refuses calls from a browser, and Earshot makes every provider call from one (ADR-0048).
 */
export const LIVE_PAIRS: readonly LivePair[] = [
  {
    stt: { provider: "deepgram", model: "nova-3" },
    llm: { provider: "groq", model: "openai/gpt-oss-20b" },
  },
];

/** The same speech-to-text with Anthropic: name it in `EVAL_LIVE_PAIRS` to compare the two. */
export const ANTHROPIC_LIVE_PAIR: LivePair = {
  stt: { provider: "deepgram", model: "nova-3" },
  llm: { provider: "anthropic", model: "claude-haiku-5-5" },
};

/**
 * The debriefs a live run plays unless told otherwise: 8 of the 30, 31 turns, so a run fits one day
 * of Groq's free plan with room for a few by hand. They cover every kind of suggestion but a
 * meeting, amounts, dates and stages, a self-correction, and sound-alike names (Acme and Akme,
 * Pier and Peer Logistics).
 */
export const LIVE_SCRIPTS: readonly string[] = [
  "d001",
  "d002",
  "d009",
  "d010",
  "d016",
  "d018",
  "d021",
  "d023",
];

/** Script ids from `EARSHOT_EVAL_SCRIPTS`, comma-separated; empty means `LIVE_SCRIPTS`. */
export function parseLiveScripts(text: string | undefined): string[] {
  const ids = (text ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  return ids.length > 0 ? ids : [...LIVE_SCRIPTS];
}

export const pairName = (pair: LivePair) =>
  `${pair.stt.provider}/${pair.stt.model} + ${pair.llm.provider}/${pair.llm.model}`;

function providerModel(text: string, where: string): ProviderModel {
  const at = text.indexOf(":");
  if (at <= 0 || at === text.length - 1) {
    throw new Error(`${where}: expected provider:model, got ${JSON.stringify(text)}`);
  }
  return { provider: text.slice(0, at).trim(), model: text.slice(at + 1).trim() };
}

/**
 * Pairs from `EVAL_LIVE_PAIRS`: comma-separated `stt-provider:model+llm-provider:model`, such
 * as `deepgram:nova-3+anthropic:claude-haiku-5-5`. Empty means `LIVE_PAIRS`.
 */
export function parsePairs(text: string | undefined): LivePair[] {
  if (!text?.trim()) return [...LIVE_PAIRS];
  return text.split(",").map((item, index) => {
    const [stt, llm, extra] = item.split("+");
    if (!stt || !llm || extra !== undefined) {
      throw new Error(`pair ${index + 1}: expected stt+llm, got ${JSON.stringify(item)}`);
    }
    return {
      stt: providerModel(stt.trim(), `pair ${index + 1}`),
      llm: providerModel(llm.trim(), `pair ${index + 1}`),
    };
  });
}

/**
 * The estimate's assumptions. The eval cassettes put a turn at about 3,600 input tokens (the
 * prompt, the demo CRM's 250 records, the transcript) and 90 to 140 output tokens; the guard
 * assumes 4,000 and 400 (reasoning bills as output), then adds a quarter to the total. An engine
 * keeps its speech socket open 20 s after the last release, and a socket-billed provider bills
 * that too. Each debrief ends with one recap call, about 800 input tokens before its proposals.
 */
export const LIVE_ESTIMATE = {
  inputTokensPerTurn: 4_000,
  outputTokensPerTurn: 400,
  recapInputTokens: 1_500,
  recapOutputTokens: 500,
  socketTailMs: 25_000,
  safetyFactor: 1.25,
} as const;

export interface LiveFixture {
  readonly script: string;
  readonly durationMs: number;
  readonly turns: number;
}

export interface PairEstimate {
  readonly pair: LivePair;
  readonly sttUsd: number;
  readonly llmUsd: number;
  readonly totalUsd: number;
}

export interface SpendEstimate {
  readonly pairs: readonly PairEstimate[];
  readonly totalUsd: number;
}

const cents = (usd: number) => Math.round(usd * 1e6) / 1e6;

function estimatedTokens(turns: number): { inputTokens: number; outputTokens: number } {
  const e = LIVE_ESTIMATE;
  return {
    inputTokens: e.inputTokensPerTurn * turns + e.recapInputTokens,
    outputTokens: e.outputTokensPerTurn * turns + e.recapOutputTokens,
  };
}

/** What a live run of every fixture on every pair should cost at most, from the price table. */
export function estimateLiveSpend(
  fixtures: readonly LiveFixture[],
  pairs: readonly LivePair[],
): SpendEstimate {
  const { socketTailMs, safetyFactor } = LIVE_ESTIMATE;
  const estimates = pairs.map((pair) => {
    let stt = 0;
    let llm = 0;
    for (const fixture of fixtures) {
      const sttPrice = priceStt({
        provider: pair.stt.provider,
        model: pair.stt.model,
        audioMs: fixture.durationMs,
        socketMs: fixture.durationMs + socketTailMs,
      });
      if (!sttPrice.ok) throw new Error(`no price for ${pair.stt.provider}/${pair.stt.model}`);
      const llmPrice = priceLlm({
        provider: pair.llm.provider,
        model: pair.llm.model,
        ...estimatedTokens(fixture.turns),
      });
      if (!llmPrice.ok) throw new Error(`no price for ${pair.llm.provider}/${pair.llm.model}`);
      stt += sttPrice.costUsd;
      llm += llmPrice.costUsd;
    }
    const sttUsd = cents(stt * safetyFactor);
    const llmUsd = cents(llm * safetyFactor);
    return { pair, sttUsd, llmUsd, totalUsd: cents(sttUsd + llmUsd) };
  });
  return {
    pairs: estimates,
    totalUsd: cents(estimates.reduce((sum, estimate) => sum + estimate.totalUsd, 0)),
  };
}

/** `EVAL_LIVE_BUDGET_USD` as dollars; throws unless it's a positive number. */
export function parseBudget(text: string | undefined): number {
  const budget = Number(text);
  if (!text?.trim() || !Number.isFinite(budget) || budget <= 0) {
    throw new Error(
      `EVAL_LIVE_BUDGET_USD must be a positive number of dollars, not ${JSON.stringify(text ?? "")}`,
    );
  }
  return budget;
}

/**
 * Groq's free plan for `openai/gpt-oss-20b`, from console.groq.com/docs/rate-limits on 2026-12-21.
 * The limits are per organization, and cached input tokens don't count towards them.
 */
export const GROQ_FREE_PLAN = {
  requestsPerDay: 100,
  tokensPerMinute: 8_000,
  tokensPerDay: 200_000,
} as const;

/**
 * Groq holds a request's whole output allowance against the minute, not what the answer uses: the
 * extractor's `maxOutputTokens` for Groq (packages/agent/src/extractor.ts).
 */
const GROQ_OUTPUT_ALLOWANCE = 3_072;

/** What a run asks of Groq at most, to hold against `GROQ_FREE_PLAN`'s day: no retries, no cache. */
export function estimateGroqDay(
  fixtures: readonly LiveFixture[],
  pairs: readonly LivePair[],
): { readonly requests: number; readonly tokens: number; readonly fits: boolean } {
  const runs = pairs.filter((pair) => pair.llm.provider === "groq").length;
  let requests = 0;
  let tokens = 0;
  for (const { turns } of fixtures) {
    const { inputTokens, outputTokens } = estimatedTokens(turns);
    requests += (turns + 1) * runs;
    tokens += (inputTokens + outputTokens) * runs;
  }
  const fits = requests <= GROQ_FREE_PLAN.requestsPerDay && tokens <= GROQ_FREE_PLAN.tokensPerDay;
  return { requests, tokens, fits };
}

/**
 * How long to leave between a pair's LLM calls so a minute's tokens stay under its limit, with no
 * help from the prompt cache: 54 s on Groq's free plan. Closer together, the app would wait out a
 * rate limit inside a turn, and the turn's latency would be Groq's limit rather than Earshot's
 * speed. `EVAL_LIVE_GROQ_TPM` raises the limit for a paid key. 0 for other providers, whose limits a serial run doesn't reach.
 */
export function llmGapMs(pair: LivePair, groqTokensPerMinute: string | undefined): number {
  if (pair.llm.provider !== "groq") return 0;
  const limit = Number(groqTokensPerMinute?.trim() || GROQ_FREE_PLAN.tokensPerMinute);
  if (!Number.isFinite(limit) || limit <= 0) {
    throw new Error(`EVAL_LIVE_GROQ_TPM must be a positive number, not "${groqTokensPerMinute}"`);
  }
  const tokens = LIVE_ESTIMATE.inputTokensPerTurn + GROQ_OUTPUT_ALLOWANCE;
  return Math.ceil((tokens / limit) * 60) * 1_000;
}

/** AssemblyAI's free tier: at most this many new streams in any minute. */
export const ASSEMBLYAI_STREAMS_PER_MINUTE = 5;

/**
 * How long to wait before opening another stream, given when the last ones opened, so no more
 * than `limit` open within any `windowMs`. 0 when one may open now.
 */
export function streamDelayMs(
  openedAt: readonly number[],
  now: number,
  limit = ASSEMBLYAI_STREAMS_PER_MINUTE,
  windowMs = 60_000,
): number {
  const recent = openedAt.filter((at) => now - at < windowMs).sort((a, b) => a - b);
  if (recent.length < limit) return 0;
  const oldest = recent[recent.length - limit] as number;
  return Math.max(0, oldest + windowMs - now);
}
