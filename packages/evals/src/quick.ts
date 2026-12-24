// The quick live check (docs/live-run.md): the live eval's debriefs as text on a live model, Groq's or
// Claude, with no browser, speech, or recap, to see in minutes what a change does to the score.
//
// - It sends the words speech-to-text heard in an earlier live run (`baselines/live-<date>.report.json`),
//   so that run is the "before", and a different score is Earshot's doing or the model's.
// - The turns go through the smoke eval's runner (`runSmoke`): the real extractor, linker and checks.
//   `scoreDebrief` and `turnProblems` score them, as they score the live eval.
// - It keeps to Groq's free plan by what each answer used, not by a fixed wait, and sits out a 429
//   itself, so a rate limit can't cost a suggestion.
// - It can ask another model, for more reasoning, or with other rules (./quick-rules.ts). That's for
//   this check only: the product offers what `LLM_MODELS` has, at low effort. What Claude needs is in
//   ./quick-claude.ts.
// - It can play every script up to three times. A model answers the same words differently, so one run
//   can't tell a better model or prompt from a lucky one.
import {
  addUsage,
  EXTRACTION_OUTPUT_TOKENS,
  findLlmPrice,
  LLM_MODELS,
  LLM_PRICES,
  llmCostUsd,
  type TokenUsage,
  ZERO_USAGE,
} from "@earshot/agent";
import type {
  LlmProvider,
  ModelRejection,
  ProposalTypeV2,
  TargetDecision,
  TurnOutcome,
} from "@earshot/core";
import { type ActualTurn, actualProposal, turnProblems } from "./check";
import { evalResponse, toolProposal } from "./generate";
import { FINAL_SETS, GROQ_FREE_PLAN, LIVE_ESTIMATE, SCRIPT_SETS } from "./live";
import {
  insteadOfCall,
  onlyFinishedCalls,
  SONNET,
  SONNET_OUTPUT_TOKENS,
  SONNET_PRICE,
  sonnetBody,
} from "./quick-claude";
import { PRODUCT_RULES, withRules } from "./quick-rules";
import { type SpendTotals, spendText } from "./quick-spend";
import { cell, type EvalReport, headlineLines, percentile, rejectionText } from "./report";
import type { DebriefScript } from "./schema";
import { demoEntity, turnTranscript } from "./session";
import { SMOKE_ESTIMATE, type SmokeRun, type SmokeStop, turnTokens } from "./smoke";
import type { FinalProposal, TurnRun } from "./understanding/run";
import { type DebriefScore, scoreDebrief } from "./understanding/score";

/**
 * The first and third are the product's. Both of Groq's have the same free limits and take strict
 * schemas (Groq's docs, 2026-12-22).
 */
export const QUICK_MODELS = [
  LLM_MODELS.groq,
  "openai/gpt-oss-20b",
  LLM_MODELS.anthropic,
  SONNET,
] as const;
export type QuickModel = (typeof QUICK_MODELS)[number];

export const quickProvider = (model: QuickModel): LlmProvider =>
  model.startsWith("claude-") ? "anthropic" : "groq";

export function parseQuickModel(text: string | undefined): QuickModel {
  const wanted = text?.trim() || LLM_MODELS.groq;
  const model = QUICK_MODELS.find((candidate) => candidate === wanted);
  if (!model) throw new Error(`--model is ${QUICK_MODELS.join(" or ")}, not "${wanted}"`);
  return model;
}

/** The product sends Groq the first. All but Haiku take both (Groq's and Anthropic's docs, 2026-12-22). */
export const QUICK_EFFORTS = ["low", "medium"] as const;
export type QuickEffort = (typeof QUICK_EFFORTS)[number];

/** Null for Haiku: the product sends it no effort, and this check sends what the product does. */
export function parseQuickEffort(text: string | undefined, model: QuickModel): QuickEffort | null {
  const wanted = text?.trim() || QUICK_EFFORTS[0];
  const effort = QUICK_EFFORTS.find((candidate) => candidate === wanted);
  if (!effort) throw new Error(`--effort is ${QUICK_EFFORTS.join(" or ")}, not "${wanted}"`);
  if (model !== LLM_MODELS.anthropic) return effort;
  if (effort !== QUICK_EFFORTS[0]) {
    throw new Error(`--effort doesn't apply to ${model}: Earshot sends it none. Leave it at low.`);
  }
  return null;
}

export const QUICK_REPEATS = [1, 2, 3] as const;

export function parseQuickRepeat(text: string | undefined): number {
  const wanted = text?.trim() || "1";
  const repeat = QUICK_REPEATS.find((candidate) => String(candidate) === wanted);
  if (!repeat) throw new Error(`--repeat is ${QUICK_REPEATS.join(", ")}, not "${wanted}"`);
  return repeat;
}

/** What `usage` costs, cache reads and writes included, from the agent's price table. */
export function quickCostUsd(model: QuickModel, usage: TokenUsage): number {
  const row =
    model === SONNET ? SONNET_PRICE : findLlmPrice(LLM_PRICES, quickProvider(model), model);
  if (!row) throw new Error(`no price for ${model}`);
  return llmCostUsd(usage, row);
}

export interface QuickEstimate {
  readonly requests: number;
  readonly tokens: number;
  readonly totalUsd: number;
  /** What a call that reports no usage is charged. */
  readonly perCallUsd: number;
  /** Null for Claude, which has no free day. */
  readonly fitsFreeDay: boolean | null;
}

export interface QuickPlan {
  readonly scripts: readonly DebriefScript[];
  readonly model: QuickModel;
  readonly effort: QuickEffort | null;
  readonly repeat?: number;
  /** Rules in place of the product's. */
  readonly rules?: string | null;
}

/** Only Sonnet's requests are cached: Haiku's are the product's, which asks for no caching. */
export const quickCaches = (model: QuickModel) => model === SONNET;

/** Sonnet's thinking in an answer. A guess until a run has shown it. */
const SONNET_THINKING = { low: 400, medium: 1_000 } as const;

/** One pass over the scripts on Claude, by the smoke eval's count of characters. */
function claudePass({ scripts, model, effort }: QuickPlan, extraTokens: number) {
  const cached = quickCaches(model);
  const thinking = effort === null ? 0 : SONNET_THINKING[effort];
  let tokens = 0;
  let usd = 0;
  let dearestUsd = 0;
  let first = true;
  for (const script of scripts) {
    for (let index = 0; index < script.turns.length; index++) {
      const turn = turnTokens(script, index);
      const system = turn.system + extraTokens;
      const prefix = turn.tool + system;
      const read = cached ? (first ? 0 : turn.tool) + (index > 0 ? system : 0) : 0;
      const usage = {
        ...ZERO_USAGE,
        inputTokens: prefix + turn.transcript,
        cachedInputTokens: read,
        cacheWriteTokens: cached ? prefix - read : 0,
        outputTokens: turn.output + thinking,
      };
      const uncached = { ...usage, cachedInputTokens: 0, cacheWriteTokens: 0 };
      first = false;
      tokens += usage.inputTokens + usage.outputTokens;
      usd += quickCostUsd(model, usage);
      dearestUsd = Math.max(dearestUsd, quickCostUsd(model, uncached));
    }
  }
  return { tokens, usd, dearestUsd };
}

/** The most a run should use when no answer needs a retry. */
export function estimateQuick(plan: QuickPlan): QuickEstimate {
  const { scripts, model, effort, repeat = 1, rules } = plan;
  const { inputTokensPerTurn, safetyFactor } = LIVE_ESTIMATE;
  const requests = repeat * scripts.reduce((sum, script) => sum + script.turns.length, 0);
  const extraChars = Math.max(0, (rules ?? PRODUCT_RULES).length - PRODUCT_RULES.length);
  const extraTokens = Math.ceil(extraChars / SMOKE_ESTIMATE.charsPerToken);
  if (quickProvider(model) === "anthropic") {
    const pass = claudePass(plan, extraTokens);
    return {
      requests,
      tokens: repeat * pass.tokens,
      totalUsd: repeat * pass.usd * safetyFactor,
      perCallUsd: pass.dearestUsd * safetyFactor,
      fitsFreeDay: null,
    };
  }
  // Medium effort can use all a first answer may: a run's longest took every token it had.
  const outputTokens =
    effort === "medium" ? EXTRACTION_OUTPUT_TOKENS.groq.first : LIVE_ESTIMATE.outputTokensPerTurn;
  const inputTokens = inputTokensPerTurn + extraTokens;
  const tokens = requests * (inputTokens + outputTokens);
  const perCallUsd =
    safetyFactor * quickCostUsd(model, { ...ZERO_USAGE, inputTokens, outputTokens });
  return {
    requests,
    tokens,
    totalUsd: requests * perCallUsd,
    perCallUsd,
    fitsFreeDay: requests <= GROQ_FREE_PLAN.requestsPerDay && tokens <= GROQ_FREE_PLAN.tokensPerDay,
  };
}

/** The script with each turn heard as it was in `before`; null when that run doesn't have them all. */
export function heardIn(before: EvalReport, script: DebriefScript): DebriefScript | null {
  const run = before.results.find((result) => result.script === script.id);
  if (!run) return null;
  const turns = script.turns.flatMap((turn, index) => {
    const heard = run.turns[index]?.transcript;
    return heard ? [{ ...turn, heard: { biased: heard, unbiased: heard } }] : [];
  });
  return turns.length === script.turns.length ? { ...script, turns } : null;
}

/** The script with every word heard right. */
export function heardRight(script: DebriefScript): DebriefScript {
  return {
    ...script,
    turns: script.turns.map((turn) => ({
      ...turn,
      heard: { biased: turn.text, unbiased: turn.text },
    })),
  };
}

/**
 * The `fetch` the extractor gets: the product's request, for this model at this effort, with `rules`
 * in place of the product's. Haiku's goes out untouched, unless there are rules.
 */
export function askModel(
  fetch: typeof globalThis.fetch,
  { model, effort, rules }: Pick<QuickPlan, "model" | "effort" | "rules">,
): typeof globalThis.fetch {
  return (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    if (typeof init?.body !== "string") throw new TypeError("expected a JSON request body");
    if (model === LLM_MODELS.anthropic && !rules) return fetch(input, init);
    const product = JSON.parse(init.body) as Record<string, unknown>;
    const body = rules ? withRules(product, rules) : product;
    const send = (asked: Record<string, unknown>) =>
      fetch(input, { ...init, body: JSON.stringify(asked) });
    if (model === LLM_MODELS.anthropic) return send(body);
    if (effort === null) throw new TypeError(`${model} needs an effort`);
    if (model === SONNET) return onlyFinishedCalls(await send(sonnetBody(body, effort)));
    return send({ ...body, model, reasoning_effort: effort });
  }) as typeof globalThis.fetch;
}

/** One answer, those Groq refused included. */
export interface AnswerTime {
  readonly ms: number;
  /** Reasoning included; null when a refused answer doesn't say. */
  readonly outputTokens: number | null;
}

/**
 * A `fetch` that times each answer, to its last byte. It goes inside `tokenPacedFetch` or
 * `sitOutClaudeLimits`, so the waits for a limit aren't in it, and leaves out what isn't an answer.
 */
export function timeAnswers(
  fetch: typeof globalThis.fetch,
  times: AnswerTime[],
  now: () => number = Date.now,
): typeof globalThis.fetch {
  return (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    const asked = now();
    const response = await fetch(input, init);
    if (response.status === 429 || response.status >= 500) return response;
    const body = (await response
      .clone()
      .json()
      .catch(() => null)) as
      | (GroqUsage & { type?: string; usage?: { output_tokens?: number } })
      | null;
    // Anthropic turned the request down, so there's no answer. Groq's 400 can be a refused one.
    if (body?.type === "error") return response;
    const outputTokens = body?.usage?.completion_tokens ?? body?.usage?.output_tokens ?? null;
    times.push({ ms: now() - asked, outputTokens });
    return response;
  }) as typeof globalThis.fetch;
}

/** The turn a request is about, by the words in it, or -1. */
function turnAsked(script: DebriefScript, init: RequestInit | undefined): number {
  const { messages } = JSON.parse(String(init?.body)) as { messages: { content?: unknown }[] };
  const asked = JSON.stringify(messages.at(-1));
  return script.turns.findIndex((turn) =>
    asked.includes(JSON.stringify(turnTranscript({ text: turn.heard.biased })).slice(1, -1)),
  );
}

/** What Groq refused, as the model wrote it, or what Claude said instead of a call, by `refusedKey`. */
export type RefusedAnswers = Map<string, string[]>;
const refusedKey = (script: string, turnIndex: number) => `${script}:${turnIndex}`;
/** An answer has 1,024 tokens at first, about this many characters. */
const REFUSED_KEPT = 4_000;

/**
 * A `fetch` that keeps what the model wrote when Groq refuses it (`failed_generation`), or when Claude
 * makes no call. The product keeps fixed codes only; this check can show the words because its scripts
 * are made up and public.
 */
export function keepRefused(
  fetch: typeof globalThis.fetch,
  script: DebriefScript,
  refused: RefusedAnswers,
): typeof globalThis.fetch {
  return (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    const response = await fetch(input, init);
    if (!response.ok && response.status !== 400 && response.status !== 422) return response;
    const body = (await response
      .clone()
      .json()
      .catch(() => null)) as { error?: { failed_generation?: unknown } } | null;
    const wrote = response.ok ? insteadOfCall(body) : body?.error?.failed_generation;
    if (wrote === undefined || wrote === null || wrote === "") return response;
    const text = typeof wrote === "string" ? wrote : JSON.stringify(wrote);
    const key = refusedKey(script.id, turnAsked(script, init));
    refused.set(key, [...(refused.get(key) ?? []), cut(text, REFUSED_KEPT)]);
    return response;
  }) as typeof globalThis.fetch;
}

/** On one line, and no longer than `most` characters. */
function cut(text: string, most: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > most ? `${line.slice(0, most)}…` : line;
}

/** The stand-in for a rehearsal: each turn's own suggestions, whatever the model asked. */
export function perfectAnswers(
  script: DebriefScript,
  provider: LlmProvider = "groq",
): typeof globalThis.fetch {
  return (async (_input: unknown, init?: RequestInit) => {
    const index = turnAsked(script, init);
    const turn = script.turns[index];
    if (!turn) return new Response("{}", { status: 500 });
    const answer = evalResponse(provider, script, index, turn.expect.map(toolProposal));
    return Response.json(answer.body, { status: answer.status });
  }) as typeof globalThis.fetch;
}

export interface TokenPaceOptions {
  readonly tokensPerMinute: number;
  readonly now?: () => number;
  /** Waits `ms`; rejects with the signal's reason if it aborts first. */
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

/**
 * Groq holds a request's whole output allowance while it runs, and its prompt. The rare retry of a
 * cut-off answer holds more (ADR-0068): if there's no room for it, Groq's 429 says how long to wait.
 */
const TOKENS_HELD = LIVE_ESTIMATE.inputTokensPerTurn + EXTRACTION_OUTPUT_TOKENS.groq.first;
/** A longer wait than this is the day's limit, not the minute's: the run should stop. */
const LONGEST_WAIT_S = 90;
const MOST_429S = 4;

interface GroqUsage {
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
    readonly prompt_tokens_details?: { readonly cached_tokens?: number } | null;
  };
}

/** The tokens an answer counts towards the minute: cached ones don't. Null when it doesn't say. */
async function countedTokens(response: Response): Promise<number | null> {
  try {
    const { usage } = (await response.clone().json()) as GroqUsage;
    if (typeof usage?.prompt_tokens !== "number") return null;
    const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
    return usage.prompt_tokens - cached + (usage.completion_tokens ?? 0);
  } catch {
    return null;
  }
}

/**
 * A `fetch` that sends each request once the minute's tokens have room for it. What's left is
 * counted from each answer's usage, or read from Groq's header if that says there's more. A 429
 * waits as long as Groq asks and is sent again, unseen by the extractor. One paced `fetch` serves
 * one run, a request at a time.
 */
export function tokenPacedFetch(
  fetch: typeof globalThis.fetch,
  { tokensPerMinute, now = Date.now, sleep }: TokenPaceOptions,
): typeof globalThis.fetch {
  const held = TOKENS_HELD;
  // Groq refuses a request that could pass the minute's whole limit, however long it waits.
  if (!(tokensPerMinute >= held)) {
    throw new Error(
      `EVAL_LIVE_GROQ_TPM must be at least ${held}, what one request can use, not ${tokensPerMinute}`,
    );
  }
  const perMs = tokensPerMinute / 60_000;
  let left = tokensPerMinute;
  let asOf = now();
  const refill = () => {
    const at = now();
    left = Math.min(tokensPerMinute, left + (at - asOf) * perMs);
    asOf = at;
  };
  return (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    const signal = init?.signal ?? new AbortController().signal;
    for (let refused = 0; ; refused++) {
      refill();
      if (left < held) {
        await sleep(Math.ceil((held - left) / perMs), signal);
        refill();
      }
      const before = left;
      const response = await fetch(input, init);
      refill();
      if (response.status === 429) {
        const wait = Number(response.headers.get("retry-after") ?? Number.NaN);
        if (!(wait <= LONGEST_WAIT_S) || refused + 1 >= MOST_429S) return response;
        await response.body?.cancel();
        await sleep(Math.ceil(wait * 1_000), signal);
        // Groq says there's room now, whatever our own count is.
        left = held;
        asOf = now();
        continue;
      }
      const counted = await countedTokens(response);
      const header = Number(response.headers.get("x-ratelimit-remaining-tokens") ?? Number.NaN);
      left = Math.max(
        0,
        before - (counted ?? TOKENS_HELD),
        Number.isFinite(header) ? Math.min(header, tokensPerMinute) : 0,
      );
      return response;
    }
  }) as typeof globalThis.fetch;
}

/** A card, as the turn made it. */
export interface QuickCard {
  readonly type: ProposalTypeV2;
  readonly target: {
    readonly decision: TargetDecision;
    /** The record it's linked to, by name and id. */
    readonly record: string | null;
    /** The words the model quoted for it. */
    readonly quote: string | null;
    /** What a question offers, likeliest first. */
    readonly offers: readonly string[];
  };
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface QuickTurn {
  readonly index: number;
  /** The words the model was sent. */
  readonly heard: string;
  readonly expected: number;
  /** Null when the run stopped before this turn. */
  readonly outcome: TurnOutcome | null;
  readonly proposals: number;
  readonly cards: readonly QuickCard[];
  readonly problems: readonly string[];
  /** Why answers were refused on the way, as fixed codes. */
  readonly rejections: readonly ModelRejection[];
  /** What Groq refused, as the model wrote it, or what Claude said instead of a call. */
  readonly refused: readonly string[];
}

export interface QuickScript {
  readonly script: string;
  /** Whether the words were the earlier run's, or the script's own. */
  readonly words: "heard" | "script";
  readonly turns: readonly QuickTurn[];
  readonly score: DebriefScore;
  /** The same script in the run the words come from. */
  readonly before: DebriefScore | null;
}

/** One pass over the scripts. */
export interface QuickRun {
  readonly results: readonly QuickScript[];
  readonly complete: boolean;
  readonly stop: SmokeStop | null;
}

export interface QuickReport {
  readonly version: 2;
  readonly createdAt: string;
  readonly model: string;
  /** Null when none was sent, as the product does for Haiku. */
  readonly effort: QuickEffort | null;
  /** The rules' name in packages/evals/rules; null for the product's. */
  readonly rules: string | null;
  /** How long the model took to answer, without the waits for its limits; null when it never did. */
  readonly answers: {
    readonly medianMs: number;
    readonly longestMs: number;
    /** The most an answer used, reasoning included. */
    readonly mostOutputTokens: number | null;
  } | null;
  /** The commit and the run. */
  readonly source: string;
  /** Answers came from the scripts, not a model: it checks the plumbing only. */
  readonly rehearsal: boolean;
  /** How many passes were asked for. A run that stops has fewer. */
  readonly repeat: number;
  readonly runs: readonly QuickRun[];
  readonly complete: boolean;
  /** Why Anthropic turned down the request that stopped the run, in its words. */
  readonly stoppedBy: string | null;
  readonly calls: number;
  readonly requests: number;
  readonly usage: TokenUsage;
  /** By the usage the provider reported. */
  readonly costUsd: number;
  /** The same, request by request, with what was never reported (./quick-spend.ts). */
  readonly spend: SpendTotals | null;
  readonly durationMs: number;
}

/** A turn as the live eval compares one: before the second witness, which a text run doesn't have. */
function actualTurn(turn: TurnRun): ActualTurn {
  return {
    turnId: turn.completed?.turnId ?? "",
    transcript: turn.utterances.biased.text,
    outcome: turn.outcome ?? "cancelled",
    proposals: turn.biased.map((proposal) => actualProposal({ ...proposal })),
    latency: null,
    rejections: turn.completed?.rejections ?? [],
  };
}

function recordName(id: string | null): string {
  return id === null ? "a new record" : `${demoEntity(id).name} (${id})`;
}

function quickCard({ type, target, fields }: FinalProposal): QuickCard {
  return {
    type,
    target: {
      decision: target.decision,
      record: target.entityId === null ? null : recordName(target.entityId),
      quote: target.mention?.quote ?? null,
      offers:
        target.decision === "ask"
          ? target.candidates.map(({ entityId }) => recordName(entityId))
          : [],
    },
    fields: Object.fromEntries(
      Object.entries(fields as Record<string, { value: unknown } | undefined>).flatMap(
        ([name, field]) => (field ? [[name, field.value]] : []),
      ),
    ),
  };
}

function answerTimes(times: readonly AnswerTime[]): QuickReport["answers"] {
  const ms = times.map((time) => time.ms);
  const medianMs = percentile(ms, 50);
  if (medianMs === null) return null;
  const tokens = times.flatMap(({ outputTokens }) => outputTokens ?? []);
  return {
    medianMs,
    longestMs: Math.max(...ms),
    mostOutputTokens: tokens.length > 0 ? Math.max(...tokens) : null,
  };
}

/**
 * Plays every script `repeat` times on one budget: each pass gets what the ones before it left. Stops
 * after a pass that doesn't finish.
 */
export async function repeatRuns(
  repeat: number,
  budgetUsd: number,
  play: (index: number, budgetUsd: number) => Promise<SmokeRun>,
): Promise<SmokeRun[]> {
  const runs: SmokeRun[] = [];
  let leftUsd = budgetUsd;
  for (let index = 0; index < repeat; index++) {
    const run = await play(index, leftUsd);
    runs.push(run);
    if (!run.complete) break;
    leftUsd -= run.spentUsd;
  }
  return runs;
}

export interface QuickReportOptions {
  readonly effort: QuickEffort | null;
  readonly rules?: string | null;
  /** Passes asked for; as many as there are runs, when left out. */
  readonly repeat?: number;
  /** What `timeAnswers` kept. */
  readonly times?: readonly AnswerTime[];
  /** What `keepRefused` kept, run by run. */
  readonly refused?: readonly RefusedAnswers[];
  /** What `keepClaudeErrors` kept. */
  readonly errors?: readonly string[];
  readonly before: EvalReport;
  /** The scripts sent with their own words. */
  readonly ownWords: ReadonlySet<string>;
  readonly createdAt: string;
  readonly source: string;
  readonly rehearsal: boolean;
  /** What every request cost; the runs' own count of it when left out. */
  readonly spend?: SpendTotals;
}

/** Why a run stopped. The guard on the budget stops one from outside, which `runSmoke` can't tell apart. */
const stopOf = ({ stop }: SmokeRun, spend: SpendTotals | undefined): SmokeRun["stop"] =>
  stop?.reason === "aborted" && spend?.full ? { reason: "budget", detail: "budget" } : stop;

function quickRun(
  run: SmokeRun,
  refused: RefusedAnswers | undefined,
  { before, ownWords, spend }: QuickReportOptions,
): QuickRun {
  const results = run.runs.map(({ script, turns }): QuickScript => {
    const actual = turns.map(actualTurn);
    const own = ownWords.has(script.id);
    const earlier = before.results.find((result) => result.script === script.id);
    return {
      script: script.id,
      words: own ? "script" : "heard",
      turns: script.turns.map((turn, index) => ({
        index,
        heard: turn.heard.biased,
        expected: turn.expect.length,
        outcome: actual[index]?.outcome ?? null,
        proposals: actual[index]?.proposals.length ?? 0,
        cards: turns[index]?.biased.map(quickCard) ?? [],
        problems: turnProblems(turn, actual[index], { exactTranscript: false, measured: false }),
        rejections: actual[index]?.rejections ?? [],
        refused: refused?.get(refusedKey(script.id, index)) ?? [],
      })),
      score: scoreDebrief(script.turns, actual).score,
      before: own ? null : (earlier?.score ?? null),
    };
  });
  return { results, complete: run.complete, stop: stopOf(run, spend) };
}

/** The report on one pass over the scripts, or several. */
export function quickReport(runs: readonly SmokeRun[], options: QuickReportOptions): QuickReport {
  const [first] = runs;
  if (!first) throw new RangeError("a report needs a run");
  const repeat = options.repeat ?? runs.length;
  const spend = options.spend ?? null;
  const sum = (of: (run: SmokeRun) => number) => runs.reduce((total, run) => total + of(run), 0);
  return {
    version: 2,
    createdAt: options.createdAt,
    model: first.model,
    effort: options.effort,
    rules: options.rules ?? null,
    // The stand-in's times and tokens say nothing about a model.
    answers: options.rehearsal ? null : answerTimes(options.times ?? []),
    source: options.source,
    rehearsal: options.rehearsal,
    repeat,
    runs: runs.map((run, index) => quickRun(run, options.refused?.[index], options)),
    complete: runs.length === repeat && runs.every((run) => run.complete),
    stoppedBy: runs.at(-1)?.stop?.reason === "provider" ? (options.errors?.at(-1) ?? null) : null,
    calls: sum((run) => run.calls),
    requests: spend?.requests ?? sum((run) => run.requests),
    usage: spend?.usage ?? runs.reduce((total, run) => addUsage(total, run.usage), ZERO_USAGE),
    costUsd: spend?.usd ?? sum((run) => run.spentUsd),
    spend,
    durationMs: sum((run) => run.durationMs),
  };
}

const count = (n: number) => n.toLocaleString("en-US");

/** Text from a model or a script as Markdown code, which nothing in it can end. */
const code = (text: string, most: number) => `\`${cut(text, most).replaceAll("`", "'")}\``;

/** A card on one line: `note on Akme (co_044), from "Akme": body "…"`. */
function cardText({ type, target, fields }: QuickCard): string {
  const on = {
    linked: `on ${target.record}`,
    ask: `asks which record: ${target.offers.join(" or ")}`,
    new: "on a new record",
    none: "on no record",
  }[target.decision];
  const from = target.quote === null ? "" : `, from ${JSON.stringify(target.quote)}`;
  const said = Object.entries(fields).map(
    ([name, value]) => `${name} ${cut(JSON.stringify(value), 160)}`,
  );
  return `${type} ${on}${from}: ${said.join(", ") || "no fields"}`;
}

/** "run 2", "runs 1 and 3", or "every run". */
function whichRuns(at: readonly number[], of: number): string {
  if (at.length === of) return "every run";
  return `run${at.length === 1 ? "" : "s"} ${at.map((run) => run + 1).join(" and ")}`;
}

/** Each different text once, with the runs it came from, in the order they first came up. */
function byText(texts: readonly (readonly string[])[]): { text: string; at: number[] }[] {
  const found = new Map<string, number[]>();
  texts.forEach((run, index) => {
    for (const text of new Set(run)) found.set(text, [...(found.get(text) ?? []), index]);
  });
  return [...found].map(([text, at]) => ({ text, at }));
}

/** A script in each run. */
type Repeats = readonly [QuickScript, ...QuickScript[]];

/** For each turn that went wrong, or had an answer refused: the words, the cards, the answers. */
function turnLines(scripts: readonly Repeats[], provider: LlmProvider): string[] {
  const refusal = provider === "groq" ? "Groq refused" : "Claude made no usable call";
  const lines = scripts.flatMap((repeats) =>
    repeats[0].turns.flatMap(({ index, heard }) => {
      const turns = repeats.flatMap(({ turns }) => turns[index] ?? []);
      const wrong = turns.filter(({ problems }) => problems.length > 0).length;
      const told = turns.map(({ problems, refused, cards }) =>
        problems.length === 0 && refused.length === 0
          ? []
          : [
              [
                ...(cards.length === 0 ? ["no cards"] : []),
                ...cards.map((card, at) => `card ${at + 1}: ${code(cardText(card), 600)}`),
                ...refused.map((text) => `${refusal}: ${code(text, 1_000)}`),
              ].join("\n"),
            ],
      );
      if (told.every((run) => run.length === 0)) return [];
      const verdict =
        wrong === 0
          ? " (right in the end)"
          : turns.length > 1
            ? ` (wrong in ${wrong} of ${turns.length} runs)`
            : "";
      return [
        `- **${repeats[0].script} turn ${index + 1}**${verdict}, heard ${code(heard, 400)}`,
        ...byText(told).flatMap(({ text, at }) =>
          turns.length === 1
            ? text.split("\n").map((line) => `  - ${line}`)
            : [
                `  - ${whichRuns(at, turns.length)}:`,
                ...text.split("\n").map((line) => `    - ${line}`),
              ],
        ),
      ];
    }),
  );
  if (lines.length === 0) return [];
  return [
    "",
    "#### What was heard, and the cards that came out",
    "",
    `Only turns with a problem or an answer ${provider === "groq" ? "Groq refused" : "without a usable call"}. \`quick-report.json\` has them all.`,
    "",
    ...lines,
  ];
}

/** Every script's scores: one number a run, or one for all when they agree. */
function repeatCells(repeats: Repeats): string {
  const { before } = repeats[0];
  return (["right", "asked", "wrong", "missed"] as const)
    .map((key) => {
      const each = repeats.map(({ score }) => score[key]);
      const now = new Set(each).size === 1 ? `${each[0]}` : each.join(", ");
      const of = key === "right" ? ` of ${repeats[0].score.expected}` : "";
      return `${now}${of}${before ? ` (${before[key]})` : ""}`;
    })
    .join(" | ");
}

export function quickMarkdown(report: QuickReport, beforeName: string): string {
  const provider: LlmProvider = report.model.startsWith("claude-") ? "anthropic" : "groq";
  const name = provider === "groq" ? "Groq" : "Claude";
  // Totals compare only if every script is in them, so a run that stopped counts only on its own.
  const finished = report.runs.filter((run) => run.complete);
  const counted = finished.length > 0 ? finished : report.runs.slice(0, 1);
  const scripts = (counted[0]?.results ?? []).map(
    ({ script }): Repeats =>
      counted.flatMap(
        ({ results }) => results.find((result) => result.script === script) ?? [],
      ) as unknown as Repeats,
  );
  const compared = scripts.some(([{ before }]) => before !== null);
  const own = scripts.filter(([{ words }]) => words === "script").length;
  const many = counted.length > 1;
  const last = report.runs.at(-1);
  const kept = FINAL_SETS.filter((set) =>
    scripts.some(([{ script }]) => SCRIPT_SETS[set].includes(script)),
  );
  const how = [
    report.effort === null ? "asked as Earshot asks it" : `${report.effort} effort`,
    ...(report.rules === null ? [] : [`with the rules in \`${report.rules}\``]),
    ...(report.repeat > 1 ? [`${report.repeat} runs`] : []),
  ].join(", ");
  const lines = [
    `### Quick check on ${report.model}, ${how}${report.rehearsal ? ": a rehearsal, not a model's score" : ""}`,
    "",
    ...headlineLines(
      scripts.map((repeats) => ({
        script: repeats[0].script,
        score: repeats[0].score,
        before: repeats[0].before,
        ...(many ? { runs: repeats.map(({ score }) => score) } : {}),
      })),
      beforeName,
    ),
    ...(many
      ? [
          "The brackets give the lowest and highest run. If two checks' brackets overlap, the difference may be luck.",
          "",
        ]
      : []),
    ...(report.complete
      ? []
      : [
          `**It didn't finish: ${last?.stop?.detail ?? "a turn went unanswered"}.** ${finished.length > 0 ? `Only the ${finished.length === 1 ? "first run is" : `first ${finished.length} runs are`} counted.` : "Don't compare these totals."}`,
          "",
          ...(report.stoppedBy ? [`Anthropic said: ${code(report.stoppedBy, 600)}`, ""] : []),
        ]),
    ...kept.flatMap((set) => [
      `**Some of these are \`${set}\` scripts, kept for the final check.** Don't change a prompt or a rule because of what you see here.`,
      "",
    ]),
    "Text only: no speech, no second witness, no recap. Each script's account was open.",
    "",
    ...(own === 0
      ? []
      : [
          `${own === scripts.length ? "These scripts were" : 'Scripts marked "its own words" were'} sent as written, as if every word had been heard right, with amounts spelled out. Don't compare them with scripts sent as Deepgram heard them.`,
          "",
        ]),
    ...(many
      ? [
          "Where the runs differ, a cell has one number for each, in order, and a problem says which runs had it.",
          "",
        ]
      : []),
    `| Script | ${["Right", "Asked", "Wrong", "Missed"].map((title) => (compared ? `${title} (before)` : title)).join(" | ")} | Problems | Answers refused on the way |`,
    "|---|---|---|---|---|---|---|",
  ];
  for (const repeats of scripts) {
    const each = (of: (turn: QuickTurn) => readonly string[]) =>
      byText(
        repeats.map(({ turns }) =>
          turns.flatMap((turn) => of(turn).map((text) => `turn ${turn.index + 1}: ${text}`)),
        ),
      )
        .map(({ text, at }) =>
          at.length === repeats.length ? text : `${text} [${whichRuns(at, repeats.length)}]`,
        )
        .join("; ") || "–";
    const [{ script, words }] = repeats;
    lines.push(
      `| ${script}${words === "script" ? " (its own words)" : ""} | ${repeatCells(repeats)} | ${cell(each((turn) => turn.problems))} | ${cell(each((turn) => turn.rejections.map(rejectionText)))} |`,
    );
  }
  const { usage, answers } = report;
  const seconds = (ms: number) => `${(ms / 1_000).toFixed(1)} s`;
  const room = {
    groq: EXTRACTION_OUTPUT_TOKENS.groq.first,
    anthropic:
      report.model === SONNET ? SONNET_OUTPUT_TOKENS : EXTRACTION_OUTPUT_TOKENS.anthropic.first,
  }[provider];
  const cached =
    provider === "groq"
      ? `${count(usage.cachedInputTokens)} cached`
      : `${count(usage.cachedInputTokens)} read from the cache, ${count(usage.cacheWriteTokens)} written to it`;
  lines.push(
    ...turnLines(scripts, provider),
    "",
    `${report.requests} requests in ${(report.durationMs / 60_000).toFixed(1)} minutes; ${count(usage.inputTokens)} tokens in (${cached}), ${count(usage.outputTokens)} out.`,
    "",
    `**Cost: ${report.spend ? spendText(report.spend) : `$${report.costUsd.toFixed(4)} at list price`}.**${report.rehearsal ? " A rehearsal, so nothing was spent." : ""}`,
    ...(answers
      ? [
          "",
          `${name} took ${seconds(answers.medianMs)} to answer at the median and ${seconds(answers.longestMs)} at the longest, without the waits for its limits.${answers.mostOutputTokens === null ? "" : ` The longest answer used ${count(answers.mostOutputTokens)} tokens, reasoning included; ${report.model === SONNET ? "this check" : "Earshot"} allows ${count(room)} on the first try.`}`,
        ]
      : []),
    "",
  );
  return lines.join("\n");
}
