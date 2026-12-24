// The live eval's guards (spec WP11 step 8; ADR-0026's cost policy). Only `eval-live` spends
// money, and only when someone starts it. Before it starts, the budget guard estimates the run's spend
// from the fixtures' durations, the price table, and the provider pairs, and refuses to start
// above `EVAL_LIVE_BUDGET_USD`. While it runs, it leaves enough time between model calls for
// Groq's free plan, and opens at most 5 new AssemblyAI streams a minute, the free tier's limit.
import { EXTRACTION_OUTPUT_TOKENS } from "@earshot/agent";
import { priceLlm, priceStt } from "@earshot/voice/prices";
import type { DebriefScript } from "./schema";
import { demoCompanyOf, demoEntity } from "./session";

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
    llm: { provider: "groq", model: "openai/gpt-oss-120b" },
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

/**
 * The script whose misheard words the extraction prompt quotes (rule 9, ADR-0063). Every total since
 * the first live run leaves it out, so they can be compared.
 */
export const QUOTED_SCRIPT = "d018";

/**
 * Scripts Earshot was tuned on, so a good score on them proves less: all of the first live run's,
 * whose mistakes the prompt's rules 9 to 13 and `kinds.ts` were written from (ADR-0067), the eight
 * that chose between models on 2026-12-22, whose mistakes the next rules are written from, and the
 * `next` set, whose questions about deals changed how a record is found (ADR-0070). Add a script when
 * a prompt, rule or threshold is changed to fit it.
 */
export const TUNED_SCRIPTS: readonly string[] = [
  "d001",
  "d002",
  "d003",
  "d004",
  "d005",
  "d006",
  "d007",
  "d008",
  "d009",
  "d010",
  "d011",
  "d012",
  "d013",
  "d015",
  "d016",
  QUOTED_SCRIPT,
  "d019",
  "d021",
  "d022",
  "d023",
  "d025",
  "d027",
  "d029",
];

/** The hand-written scripts no live run had used before 2026-12-22, in order. */
const UNUSED_SCRIPTS = [
  "d013",
  "d014",
  "d015",
  "d017",
  "d019",
  "d020",
  "d022",
  "d024",
  "d025",
  "d026",
  "d027",
  "d028",
  "d029",
  "d030",
];

/** The scripts written on 2026-12-23 for final checks (`FRESH_DEBRIEFS`), d201 to d216. */
const FRESH_SCRIPTS = Array.from({ length: 16 }, (_, place) => `d${201 + place}`);

/**
 * Sets of scripts by name, for the workflow's `scripts` box. They split `UNUSED_SCRIPTS` by place, one
 * for `next` and one for `holdout`, so what's in a script had no say. `next` is for choosing between
 * models and prompt rules. `holdout` is for the final check only: once something has been changed
 * because of it, it can't show how Earshot does on debriefs it wasn't fitted to. `fresh-a` and
 * `fresh-b` split `FRESH_SCRIPTS` the same way, for one final check each, in the quick check only.
 */
export const SCRIPT_SETS = {
  next: UNUSED_SCRIPTS.filter((_, place) => place % 2 === 0),
  holdout: UNUSED_SCRIPTS.filter((_, place) => place % 2 === 1),
  "fresh-a": FRESH_SCRIPTS.filter((_, place) => place % 2 === 0),
  "fresh-b": FRESH_SCRIPTS.filter((_, place) => place % 2 === 1),
} as const;

/** The sets kept for a final check: a report that plays one says not to change anything because of it. */
export const FINAL_SETS = [
  "holdout",
  "fresh-a",
  "fresh-b",
] as const satisfies readonly (keyof typeof SCRIPT_SETS)[];

const isSet = (name: string): name is keyof typeof SCRIPT_SETS => Object.hasOwn(SCRIPT_SETS, name);

/**
 * The account a script assumes is open in Earshot, by name: its `focusEntityId`, or that contact's or
 * deal's company. Null for a script with none.
 */
export function scriptAccount(script: Pick<DebriefScript, "focusEntityId">): string | null {
  const company = script.focusEntityId ? demoCompanyOf(script.focusEntityId) : undefined;
  return company ? demoEntity(company).name : null;
}

/**
 * Script ids from `EARSHOT_EVAL_SCRIPTS`, comma-separated, or the name of a set; empty means
 * `LIVE_SCRIPTS`.
 */
export function parseLiveScripts(text: string | undefined): string[] {
  const ids = (text ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
    .flatMap((id) => (isSet(id) ? SCRIPT_SETS[id] : id));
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
  /** The second witness, when it listens too. */
  readonly witnessUsd: number;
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

/** Whether the second witness listens too: one Groq Whisper request a turn, whatever the pair. */
export interface EstimateOptions {
  readonly witness?: boolean;
}

/** Groq bills a Whisper request for at least this much audio. */
const WITNESS_MIN_MS = 10_000;

/**
 * The most audio the second witness can be billed for in a script, however its length is split
 * between turns: one turn holds all of it, and every other is billed the minimum.
 */
const witnessBilledMs = ({ durationMs, turns }: LiveFixture) =>
  turns < 1 ? 0 : Math.max(WITNESS_MIN_MS, durationMs) + (turns - 1) * WITNESS_MIN_MS;

function witnessUsd(fixture: LiveFixture): number {
  const audioMs = witnessBilledMs(fixture);
  if (audioMs === 0) return 0;
  const price = priceStt({ ...WITNESS_MODEL, audioMs, socketMs: 0 });
  if (!price.ok) throw new Error(`no price for ${WITNESS_MODEL.provider}/${WITNESS_MODEL.model}`);
  return price.costUsd;
}

/** What a live run of every fixture on every pair should cost at most, from the price table. */
export function estimateLiveSpend(
  fixtures: readonly LiveFixture[],
  pairs: readonly LivePair[],
  { witness = false }: EstimateOptions = {},
): SpendEstimate {
  const { socketTailMs, safetyFactor } = LIVE_ESTIMATE;
  const estimates = pairs.map((pair) => {
    let stt = 0;
    let llm = 0;
    let second = 0;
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
      if (witness) second += witnessUsd(fixture);
    }
    const sttUsd = cents(stt * safetyFactor);
    const llmUsd = cents(llm * safetyFactor);
    const witnessed = cents(second * safetyFactor);
    return {
      pair,
      sttUsd,
      llmUsd,
      witnessUsd: witnessed,
      totalUsd: cents(sttUsd + llmUsd + witnessed),
    };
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
 * Groq's free plan for `openai/gpt-oss-120b`, from console.groq.com/docs/rate-limits on 2026-12-22.
 * The limits are per organization, and cached input tokens don't count towards them.
 */
export const GROQ_FREE_PLAN = {
  requestsPerDay: 100,
  tokensPerMinute: 8_000,
  tokensPerDay: 200_000,
} as const;

/** The second witness (packages/voice's `WITNESS_MODEL`), which every pair shares. */
const WITNESS_MODEL: ProviderModel = { provider: "groq", model: "whisper-large-v3-turbo" };

/** The free plan's day for the second witness's model, which is counted apart from the LLM's. */
export const GROQ_FREE_WITNESS = { requestsPerDay: 100, audioSecondsPerDay: 7_200 } as const;

/** What the second witness asks of Groq in a run: a request a turn, and the audio they carry. */
export function estimateWitnessDay(
  fixtures: readonly LiveFixture[],
  pairs: readonly LivePair[],
): { readonly requests: number; readonly audioSeconds: number; readonly fits: boolean } {
  const sum = (of: (fixture: LiveFixture) => number) =>
    fixtures.reduce((total, fixture) => total + of(fixture), 0) * pairs.length;
  const requests = sum(({ turns }) => turns);
  // Counted as it's billed, which can only overstate the day.
  const audioSeconds = Math.ceil(sum(witnessBilledMs) / 1_000);
  const fits =
    requests <= GROQ_FREE_WITNESS.requestsPerDay &&
    audioSeconds <= GROQ_FREE_WITNESS.audioSecondsPerDay;
  return { requests, audioSeconds, fits };
}

/**
 * Groq holds a request's whole output allowance against the minute, not what the answer uses. The
 * gap leaves room for the bigger one, a cut-off answer's retry (ADR-0068), so no turn's latency is
 * Groq's limit.
 */
const GROQ_OUTPUT_ALLOWANCE = EXTRACTION_OUTPUT_TOKENS.groq.cutOff;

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
