// The memory reader's live run (Phase 7 WP1; ADR 0057): a fixture's questions (v1 by default) on a
// real provider, on keys from the local environment, under a budget. It spends money, so it runs
// only with EARSHOT_MEMORY_LIVE=1 and the chosen providers' keys (EVAL_ANTHROPIC_KEY,
// EVAL_GROQ_KEY), and only a person runs it; CI never does. This module is its logic, so a $0 test
// can drive it on cassettes; the command is scripts/memory-live.ts. In order:
//
// - The estimate prices each question's request as the reader sends it (the instructions, the
//   prompt, the tool definition) at 2.5 characters a token plus the tool-use overhead, and an
//   answer the size of the reference's, half again, plus Groq's reasoning. The worst case is both
//   attempts (the validation retry), a quarter more. `--estimate` prints it with no key and no
//   network; the ceiling beside it is both attempts at the output limit.
// - The plan refuses unless the budget is a positive number of dollars at most $2 (the phase's API
//   budget) and the worst case fits it. Only then does it look at the environment: the flag, then
//   each chosen provider's key. No key is read until the estimate has passed.
// - The run asks each question not yet recorded, in fixture order, through `answerQuestion` on the
//   provider's direct endpoint. Before each it checks the spend so far plus that question's worst
//   case is within the budget, and stops otherwise. Requests are paced (`paceMs` between starts).
//   A 429 waits its Retry-After and asks again, up to three times; a wait over 15 minutes stops the
//   run, to resume later.
// - Resuming: questions recorded in an earlier run are skipped and replayed from their cassettes at
//   $0, so the candidate file covers every question either way.
// - What it reports is numbers and fixed codes: never a key, a prompt, or an answer's words.
import {
  findLlmPrice,
  LLM_MODELS,
  LLM_PRICES,
  llmCostUsd,
  roundUsd,
  ZERO_USAGE,
} from "@earshot/agent";
import {
  answerQuestion,
  MEMORY_MAX_OUTPUT_TOKENS,
  type MemoryAnswer,
  SUBMIT_ANSWER,
  SUBMIT_ANSWER_DESCRIPTION,
  SUBMIT_ANSWER_JSON_SCHEMA,
} from "@earshot/agent/memory";
import { type Cassette, RECORD_KEY_VARIABLES } from "@earshot/agent/testing";
import type { LlmProvider } from "@earshot/core";
import { SMOKE_ESTIMATE } from "../../smoke/budget";
import { scoreAnswers } from "../index";
import { type CandidateRow, candidateRow, replayMemoryQuestion } from "./eval";
import { oracleAnswer } from "./oracle";
import {
  type FixtureQuestion,
  fixtureSources,
  type MemoryFixture,
  preparedQuestion,
  questionInput,
} from "./questions";

/** The flag that turns the live run on, beside each provider's key. */
export const MEMORY_LIVE_FLAG = "EARSHOT_MEMORY_LIVE";
/** Where each provider's key comes from: the live eval's variables (spec §2.2). */
export const MEMORY_LIVE_KEYS: Readonly<Record<LlmProvider, string>> = RECORD_KEY_VARIABLES;
export const MEMORY_LIVE_DEFAULT_BUDGET_USD = 1;
/** The most a run may be allowed: the phase's whole API budget (ADR 0057). More is a typo. */
export const MEMORY_LIVE_MAX_BUDGET_USD = 2;
/** Calls priced per question: the call and its validation retry. */
export const MEMORY_LIVE_WORST_ATTEMPTS = 2;
/** The retry's feedback, in tokens: a few lines of problems. */
export const MEMORY_LIVE_FEEDBACK_TOKENS = 150;
/** A 429 is asked again this many times, after its Retry-After. */
export const MEMORY_LIVE_RATE_RETRIES = 3;
/** A Retry-After longer than this stops the run instead (Groq's daily limit): resume later. */
export const MEMORY_LIVE_MAX_WAIT_MS = 15 * 60_000;
/**
 * The gap between request starts unless `--pace-ms` says otherwise: none on Anthropic; on Groq,
 * about four calls a minute, inside the free tier's 8,000 tokens a minute. Its 200,000 tokens a
 * day still stop a full run partway, so record it and resume the next day.
 */
export const MEMORY_LIVE_DEFAULT_PACE_MS: Readonly<Record<LlmProvider, number>> = {
  anthropic: 0,
  groq: 15_000,
};

/** The tool definition's characters, as the request carries them. */
const TOOL_CHARS =
  SUBMIT_ANSWER.length +
  SUBMIT_ANSWER_DESCRIPTION.length +
  JSON.stringify(SUBMIT_ANSWER_JSON_SCHEMA).length;

export interface QuestionEstimate {
  /** One call's request and answer, in estimated tokens. */
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Both attempts, a quarter more. */
  readonly usd: number;
  /** Both attempts at the output limit. */
  readonly ceilingUsd: number;
}

function priceOf(provider: LlmProvider) {
  const model = LLM_MODELS[provider];
  const price = findLlmPrice(LLM_PRICES, provider, model);
  if (!price) throw new Error(`The price table has no row for ${provider}/${model}.`);
  return { model, price };
}

/** One question's estimate on a provider. */
export function estimateMemoryQuestion(
  provider: LlmProvider,
  fixture: MemoryFixture,
  question: FixtureQuestion,
): QuestionEstimate {
  const { price } = priceOf(provider);
  const sources = fixtureSources(fixture);
  const { prompt } = preparedQuestion(sources, question);
  const chars = prompt.instructions.length + prompt.prompt.length + TOOL_CHARS;
  const inputTokens =
    Math.ceil(chars / SMOKE_ESTIMATE.charsPerToken) + SMOKE_ESTIMATE.toolOverheadTokens;
  const answer = JSON.stringify(oracleAnswer(question, prompt.turns));
  const outputTokens =
    Math.ceil((answer.length / SMOKE_ESTIMATE.charsPerToken) * SMOKE_ESTIMATE.outputFactor) +
    SMOKE_ESTIMATE.outputOverheadTokens +
    SMOKE_ESTIMATE.reasoningTokens[provider];
  const input = MEMORY_LIVE_WORST_ATTEMPTS * inputTokens + MEMORY_LIVE_FEEDBACK_TOKENS;
  const cost = (output: number) =>
    llmCostUsd({ ...ZERO_USAGE, inputTokens: input, outputTokens: output }, price);
  return {
    inputTokens,
    outputTokens,
    usd: roundUsd(cost(MEMORY_LIVE_WORST_ATTEMPTS * outputTokens) * SMOKE_ESTIMATE.safetyFactor),
    ceilingUsd: roundUsd(
      cost(MEMORY_LIVE_WORST_ATTEMPTS * MEMORY_MAX_OUTPUT_TOKENS[provider]) *
        SMOKE_ESTIMATE.safetyFactor,
    ),
  };
}

export interface MemoryLiveEstimate {
  readonly provider: LlmProvider;
  readonly model: string;
  /** Questions to ask: the fixture's, less those recorded already. */
  readonly questions: number;
  /** One call per question, summed. */
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** The worst case: both attempts on every question, a quarter more. */
  readonly usd: number;
  /** Both attempts at the output limit on every question. */
  readonly ceilingUsd: number;
  /**
   * Each question's ceiling: both attempts at the output limit, a quarter more. The run reserves it
   * before it asks, so no answer, however long, can take the spend past the budget.
   */
  readonly perQuestion: Readonly<Record<string, number>>;
}

/** A provider's estimate for the questions not yet recorded. */
export function estimateMemoryLive(
  provider: LlmProvider,
  fixture: MemoryFixture,
  recorded: ReadonlySet<string> = new Set(),
): MemoryLiveEstimate {
  const { model } = priceOf(provider);
  let inputTokens = 0;
  let outputTokens = 0;
  let usd = 0;
  let ceilingUsd = 0;
  const perQuestion: Record<string, number> = {};
  let questions = 0;
  for (const question of fixture.questions.values()) {
    if (recorded.has(question.id)) continue;
    const estimate = estimateMemoryQuestion(provider, fixture, question);
    questions++;
    inputTokens += estimate.inputTokens;
    outputTokens += estimate.outputTokens;
    usd += estimate.usd;
    ceilingUsd += estimate.ceilingUsd;
    perQuestion[question.id] = estimate.ceilingUsd;
  }
  return {
    provider,
    model,
    questions,
    inputTokens,
    outputTokens,
    usd: roundUsd(usd),
    ceilingUsd: roundUsd(ceilingUsd),
    perQuestion,
  };
}

export interface MemoryLivePlanInput {
  readonly providers: readonly LlmProvider[];
  readonly fixture: MemoryFixture;
  readonly budgetUsd: number;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Questions each provider has recorded already: skipped, and not priced. */
  readonly recorded?: Readonly<Partial<Record<LlmProvider, ReadonlySet<string>>>>;
}

interface PlanBase {
  readonly providers: readonly LlmProvider[];
  readonly fixture: MemoryFixture;
  readonly budgetUsd: number;
  readonly estimates: readonly MemoryLiveEstimate[];
  readonly estimateUsd: number;
}

export type MemoryLivePlan =
  | (PlanBase & {
      readonly ok: true;
      readonly keys: Readonly<Partial<Record<LlmProvider, string>>>;
    })
  | (PlanBase & { readonly ok: false; readonly refusal: string });

const usd = (amount: number) => `$${amount.toFixed(4)}`;

/**
 * Prices the run, then decides whether it may start. The order is the point: the budget and the
 * estimate are checked before the environment is, and a key is read only once all else passes.
 * The start check uses the worst case; the run itself reserves each question's ceiling before it
 * asks (`runMemoryLive`), so the budget holds even when answers run long.
 */
export function planMemoryLive(input: MemoryLivePlanInput): MemoryLivePlan {
  const providers = [...new Set(input.providers)];
  const estimates = providers.map((provider) =>
    estimateMemoryLive(provider, input.fixture, input.recorded?.[provider]),
  );
  const estimateUsd = roundUsd(estimates.reduce((sum, estimate) => sum + estimate.usd, 0));
  const base: PlanBase = {
    providers,
    fixture: input.fixture,
    budgetUsd: input.budgetUsd,
    estimates,
    estimateUsd,
  };
  const refuse = (refusal: string): MemoryLivePlan => ({ ...base, ok: false, refusal });
  if (providers.length === 0) return refuse("No provider was chosen: anthropic, groq, or all.");
  if (
    !Number.isFinite(input.budgetUsd) ||
    input.budgetUsd <= 0 ||
    input.budgetUsd > MEMORY_LIVE_MAX_BUDGET_USD
  ) {
    return refuse(
      `The budget is a positive number of dollars, at most ${usd(MEMORY_LIVE_MAX_BUDGET_USD)}.`,
    );
  }
  if (estimateUsd > input.budgetUsd) {
    return refuse(
      `The worst case, ${usd(estimateUsd)}, is over the budget, ${usd(input.budgetUsd)}: not starting.`,
    );
  }
  if (input.env[MEMORY_LIVE_FLAG] !== "1") {
    return refuse(
      `The live run is off. It spends money, so it needs ${MEMORY_LIVE_FLAG}=1 and ${providers
        .map((provider) => MEMORY_LIVE_KEYS[provider])
        .join(" and ")}.`,
    );
  }
  const keys: Partial<Record<LlmProvider, string>> = {};
  const missing: string[] = [];
  for (const provider of providers) {
    const key = input.env[MEMORY_LIVE_KEYS[provider]]?.trim() ?? "";
    if (key === "") missing.push(MEMORY_LIVE_KEYS[provider]);
    else keys[provider] = key;
  }
  if (missing.length > 0) return refuse(`${missing.join(" and ")} isn't set.`);
  return { ...base, ok: true, keys };
}

/** One provider's run, as numbers and fixed codes. */
export interface MemoryLiveProviderReport {
  readonly provider: LlmProvider;
  readonly model: string;
  /** Asked live in this run, and replayed from an earlier run's recording. */
  readonly asked: number;
  readonly replayed: number;
  readonly answered: number;
  readonly derived: number;
  readonly abstained: number;
  /** Failed calls by fixed code (`rate_limited`, `invalid_output`, …). */
  readonly failed: Readonly<Record<string, number>>;
  readonly score: {
    readonly correct: number;
    readonly total: number;
    readonly supportedKnown: number;
    readonly known: number;
  };
  /** Given answers the scorer accepts, of all given. */
  readonly faithful: { readonly n: number; readonly of: number };
  /** This run's calls only. */
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  /** The scorer's candidate rows: every question asked or replayed. */
  readonly rows: readonly CandidateRow[];
}

export interface MemoryLiveReport {
  readonly budgetUsd: number;
  readonly estimateUsd: number;
  readonly spentUsd: number;
  readonly providers: readonly MemoryLiveProviderReport[];
  /** Why the run stopped early, if it did: the budget, or a provider's rate limit. */
  readonly stopped: string | null;
}

/** A question's answer, live: what the script records and saves. */
export interface MemoryLiveAnswer {
  readonly provider: LlmProvider;
  readonly question: string;
  readonly result: MemoryAnswer;
  /** Whether a recording should keep it: not a rate limit, outage or cancellation, which a resumed run asks again. */
  readonly keep: boolean;
}

export interface RunMemoryLiveOptions {
  /** The fetch for one attempt at a question: the real one (or a recorder over it) live, a cassette's in tests. */
  readonly fetchFor?: (provider: LlmProvider, question: string) => typeof globalThis.fetch;
  /** Earlier runs' cassettes by provider and question: replayed at $0, not asked. */
  readonly recorded?: Readonly<Partial<Record<LlmProvider, Readonly<Record<string, Cassette>>>>>;
  /** The gap between request starts, in ms: one for every provider, or each its own (the default). */
  readonly paceMs?: number | Readonly<Partial<Record<LlmProvider, number>>>;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** After each question asked live, e.g. to save its recording. */
  readonly onAnswer?: (answer: MemoryLiveAnswer) => void | Promise<void>;
}

/** Failures worth asking again in a resumed run, so not recorded. */
const TRANSIENT = new Set(["rate_limited", "provider_error", "cancelled", "key_rejected"]);

/**
 * Runs a plan that passed, provider by provider. Before every question it reserves that question's
 * ceiling against the budget, on what the provider actually billed so far.
 */
export async function runMemoryLive(
  plan: Extract<MemoryLivePlan, { ok: true }>,
  options: RunMemoryLiveOptions = {},
): Promise<MemoryLiveReport> {
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const paceFor = (provider: LlmProvider) =>
    Math.max(
      0,
      typeof options.paceMs === "number"
        ? options.paceMs
        : (options.paceMs?.[provider] ?? MEMORY_LIVE_DEFAULT_PACE_MS[provider]),
    );
  const sources = fixtureSources(plan.fixture);
  const questions = [...plan.fixture.questions.values()];
  const reports: MemoryLiveProviderReport[] = [];
  let spentUsd = 0;
  let stopped: string | null = null;
  for (const estimate of plan.estimates) {
    const { provider } = estimate;
    // Each provider's limits are its own, so its pace starts afresh.
    const paceMs = paceFor(provider);
    let lastStart = Number.NEGATIVE_INFINITY;
    const paced =
      (fetch: typeof globalThis.fetch): typeof globalThis.fetch =>
      async (input, init) => {
        const wait = lastStart + paceMs - now();
        if (wait > 0) await sleep(wait);
        lastStart = now();
        return fetch(input, init);
      };
    const recorded = options.recorded?.[provider] ?? {};
    const results: MemoryAnswer[] = [];
    const rows: CandidateRow[] = [];
    let asked = 0;
    let replayed = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let costUsd = 0;
    for (const question of questions) {
      const cassette = recorded[question.id];
      if (cassette) {
        const run = await replayMemoryQuestion(provider, sources, question, cassette);
        rows.push(candidateRow(question.id, run.result));
        results.push(run.result);
        replayed++;
        continue;
      }
      if (stopped) continue;
      // Reserve the question's ceiling, not its estimate: the spend so far is what the provider
      // billed, so the budget holds whatever length the model answers at.
      const reserve = estimate.perQuestion[question.id] ?? 0;
      if (spentUsd + reserve > plan.budgetUsd) {
        stopped = `Stopped before ${provider}'s question ${asked + replayed + 1} of ${questions.length}: ${usd(spentUsd)} spent and its ceiling, ${usd(reserve)}, would pass the budget.`;
        continue;
      }
      let result: MemoryAnswer | null = null;
      for (let attempt = 0; ; attempt++) {
        const fetch = options.fetchFor?.(provider, question.id) ?? globalThis.fetch;
        result = await answerQuestion({
          ...questionInput(sources, question),
          provider,
          apiKey: plan.keys[provider] ?? "",
          fetch: paced(fetch),
          signal: new AbortController().signal,
        });
        spentUsd = roundUsd(spentUsd + result.costUsd);
        inputTokens += result.usage.inputTokens;
        outputTokens += result.usage.outputTokens;
        costUsd = roundUsd(costUsd + result.costUsd);
        if (result.failure?.code !== "rate_limited") break;
        const wait = result.failure.retryAfterMs ?? Math.max(paceMs, 60_000);
        if (attempt >= MEMORY_LIVE_RATE_RETRIES || wait > MEMORY_LIVE_MAX_WAIT_MS) {
          stopped = `${provider} is rate limited (asked to wait ${Math.ceil(wait / 1000)} s): stopped; run again with the same --record directory to resume.`;
          break;
        }
        await sleep(wait);
      }
      asked++;
      if (result.failure?.code === "key_rejected") {
        stopped = `${provider} rejected the key (${result.failure.detail}): stopped.`;
      }
      const keep = !(result.failure && TRANSIENT.has(result.failure.code));
      await options.onAnswer?.({ provider, question: question.id, result, keep });
      if (stopped && !keep) continue;
      rows.push(candidateRow(question.id, result));
      results.push(result);
    }
    const report = scoreAnswers(plan.fixture, rows);
    const failedIds = new Set(report.failures.map((failure) => failure.questionId));
    const given = rows.filter((row) => row.answer !== null);
    const failed: Record<string, number> = {};
    for (const result of results) {
      if (result.failure) failed[result.failure.code] = (failed[result.failure.code] ?? 0) + 1;
    }
    reports.push({
      provider,
      model: estimate.model,
      asked,
      replayed,
      answered: results.filter((result) => result.answer?.status === "answered").length,
      derived: results.filter((result) => result.answer?.derived).length,
      abstained: results.filter((result) => result.answer?.status === "abstained").length,
      failed,
      score: {
        correct: report.correct,
        total: report.total,
        supportedKnown: report.supportedKnown,
        known: report.known,
      },
      faithful: {
        n: given.filter((row) => !failedIds.has(row.questionId)).length,
        of: given.length,
      },
      inputTokens,
      outputTokens,
      costUsd,
      rows,
    });
  }
  return {
    budgetUsd: plan.budgetUsd,
    estimateUsd: plan.estimateUsd,
    spentUsd,
    providers: reports,
    stopped,
  };
}

const pct = (n: number, of: number) => (of === 0 ? "n/a" : `${((100 * n) / of).toFixed(1)}%`);

/** The estimate as a table: tokens and dollars, no words. */
export function memoryEstimateMarkdown(
  estimates: readonly MemoryLiveEstimate[],
  fixtureName: string,
): string {
  const lines = [
    `Memory reader, live run estimate on ${fixtureName} (no key, no network):`,
    "",
    "| Provider | Questions | Input tokens (one call each) | Output tokens (one call each) | Worst case (both attempts, +25%) | Ceiling (both attempts at the output limit) |",
    "|---|---|---|---|---|---|",
  ];
  for (const e of estimates) {
    lines.push(
      `| ${e.provider}/${e.model} | ${e.questions} | ${e.inputTokens} | ${e.outputTokens} | ${usd(e.usd)} | ${usd(e.ceilingUsd)} |`,
    );
  }
  const total = roundUsd(estimates.reduce((sum, e) => sum + e.usd, 0));
  const ceiling = roundUsd(estimates.reduce((sum, e) => sum + e.ceilingUsd, 0));
  lines.push("", `Worst case in all: ${usd(total)}; ceiling in all: ${usd(ceiling)}.`);
  return lines.join("\n");
}

/** The run's summary: numbers only. */
export function memoryLiveMarkdown(report: MemoryLiveReport, fixtureName: string): string {
  const lines = [
    `Memory reader, live run on ${fixtureName}.`,
    "",
    "| Provider | Asked | Replayed | Answered | Derived | Abstained | Failed calls | Scorer | Supported, answerable | Faithfulness | Tokens in/out | Cost |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const p of report.providers) {
    const failed = Object.entries(p.failed)
      .map(([code, n]) => `${n} ${code}`)
      .join(", ");
    lines.push(
      `| ${p.provider}/${p.model} | ${p.asked} | ${p.replayed} | ${p.answered} | ${p.derived} | ${p.abstained} | ${failed || "0"} | ${p.score.correct}/${p.score.total} | ${p.score.supportedKnown}/${p.score.known} (${pct(p.score.supportedKnown, p.score.known)}) | ${p.faithful.n}/${p.faithful.of} (${pct(p.faithful.n, p.faithful.of)}) | ${p.inputTokens}/${p.outputTokens} | ${usd(p.costUsd)} |`,
    );
  }
  lines.push("");
  if (report.stopped) lines.push(report.stopped, "");
  lines.push(
    `Worst case ${usd(report.estimateUsd)}; spent ${usd(report.spentUsd)} of a budget of ${usd(report.budgetUsd)}.`,
  );
  return lines.join("\n");
}
