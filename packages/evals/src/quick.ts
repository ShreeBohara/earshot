// The quick live check (docs/live-run.md): the live eval's debriefs as text on a live Groq model,
// with no browser, speech, or recap, to see in minutes what a change to Earshot does to the score.
//
// - It sends the words speech-to-text heard in an earlier live run (`baselines/live-<date>.report.json`),
//   so that run is the "before", and a different score is Earshot's doing or the model's.
// - The turns go through the smoke eval's runner (`runSmoke`): the real extractor, linker and checks.
//   `scoreDebrief` and `turnProblems` score them, as they score the live eval.
// - It keeps to Groq's free plan by what each answer used, not by a fixed wait, and sits out a 429
//   itself, so a rate limit can't cost a suggestion.
// - It can ask the smaller model, or for more reasoning. That's for this check only: the product offers
//   what `LLM_MODELS` has, at low effort.
import { EXTRACTION_OUTPUT_TOKENS, LLM_MODELS, type TokenUsage } from "@earshot/agent";
import type { ModelRejection, ProposalTypeV2, TargetDecision, TurnOutcome } from "@earshot/core";
import { priceLlm } from "@earshot/voice/prices";
import { type ActualTurn, actualProposal, turnProblems } from "./check";
import { evalResponse, toolProposal } from "./generate";
import { GROQ_FREE_PLAN, LIVE_ESTIMATE } from "./live";
import {
  cell,
  type EvalReport,
  headlineLines,
  percentile,
  rejectionText,
  scoreCells,
} from "./report";
import type { DebriefScript } from "./schema";
import { demoEntity, turnTranscript } from "./session";
import type { SmokeRun, SmokeStop } from "./smoke";
import type { FinalProposal, TurnRun } from "./understanding/run";
import { type DebriefScore, scoreDebrief } from "./understanding/score";

/** Both have the same free limits and take strict schemas (Groq's docs, 2026-12-22). */
export const QUICK_MODELS = [LLM_MODELS.groq, "openai/gpt-oss-20b"] as const;
export type QuickModel = (typeof QUICK_MODELS)[number];

export function parseQuickModel(text: string | undefined): QuickModel {
  const wanted = text?.trim() || LLM_MODELS.groq;
  const model = QUICK_MODELS.find((candidate) => candidate === wanted);
  if (!model) throw new Error(`--model is ${QUICK_MODELS.join(" or ")}, not "${wanted}"`);
  return model;
}

/** `reasoning_effort`: the product sends the first. Both models take both (Groq's docs, 2026-12-22). */
export const QUICK_EFFORTS = ["low", "medium"] as const;
export type QuickEffort = (typeof QUICK_EFFORTS)[number];

export function parseQuickEffort(text: string | undefined): QuickEffort {
  const wanted = text?.trim() || QUICK_EFFORTS[0];
  const effort = QUICK_EFFORTS.find((candidate) => candidate === wanted);
  if (!effort) throw new Error(`--effort is ${QUICK_EFFORTS.join(" or ")}, not "${wanted}"`);
  return effort;
}

/** What `usage` costs on a Groq model, from the price table. */
export function quickCostUsd(model: QuickModel, usage: TokenUsage): number {
  const price = priceLlm({
    provider: "groq",
    model,
    inputTokens: usage.inputTokens,
    cachedInputTokens: usage.cachedInputTokens,
    outputTokens: usage.outputTokens,
  });
  if (!price.ok) throw new Error(`no price for groq/${model}`);
  return price.costUsd;
}

export interface QuickEstimate {
  readonly requests: number;
  readonly tokens: number;
  readonly totalUsd: number;
  readonly perCallUsd: number;
  readonly fitsFreeDay: boolean;
}

/** The most a run should use, by the live eval's assumptions, when no answer needs a retry. */
export function estimateQuick(
  scripts: readonly DebriefScript[],
  model: QuickModel,
  effort: QuickEffort,
): QuickEstimate {
  const { inputTokensPerTurn, safetyFactor } = LIVE_ESTIMATE;
  // No run has shown what medium effort uses, so it counts all a first answer may.
  const outputTokensPerTurn =
    effort === "low" ? LIVE_ESTIMATE.outputTokensPerTurn : EXTRACTION_OUTPUT_TOKENS.groq.first;
  const requests = scripts.reduce((sum, script) => sum + script.turns.length, 0);
  const tokens = requests * (inputTokensPerTurn + outputTokensPerTurn);
  const perCallUsd =
    safetyFactor *
    quickCostUsd(model, {
      inputTokens: inputTokensPerTurn,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: outputTokensPerTurn,
      reasoningTokens: 0,
    });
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

/** The `fetch` the extractor gets: the product's request, for this model at this effort. */
export function askModel(
  fetch: typeof globalThis.fetch,
  model: QuickModel,
  effort: QuickEffort,
): typeof globalThis.fetch {
  return (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    if (typeof init?.body !== "string") throw new TypeError("expected a JSON request body");
    const body = { ...JSON.parse(init.body), model, reasoning_effort: effort };
    return fetch(input, { ...init, body: JSON.stringify(body) });
  }) as typeof globalThis.fetch;
}

/** One answer from Groq, refused ones included. */
export interface AnswerTime {
  readonly ms: number;
  /** Reasoning included; null when a refused answer doesn't say. */
  readonly outputTokens: number | null;
}

/**
 * A `fetch` that times each answer, to its last byte. It goes inside `tokenPacedFetch`, so the waits
 * for Groq's limits aren't in it, and leaves out the 429s.
 */
export function timeAnswers(
  fetch: typeof globalThis.fetch,
  times: AnswerTime[],
  now: () => number = Date.now,
): typeof globalThis.fetch {
  return (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    const asked = now();
    const response = await fetch(input, init);
    if (response.status === 429) return response;
    const body = (await response
      .clone()
      .json()
      .catch(() => null)) as GroqUsage | null;
    times.push({ ms: now() - asked, outputTokens: body?.usage?.completion_tokens ?? null });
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

/** What Groq refused, as the model wrote it, by `refusedKey`. */
export type RefusedAnswers = Map<string, string[]>;
const refusedKey = (script: string, turnIndex: number) => `${script}:${turnIndex}`;
/** An answer has 1,024 tokens at first, about this many characters. */
const REFUSED_KEPT = 4_000;

/**
 * A `fetch` that keeps what the model wrote when Groq refuses it (`failed_generation`). The product
 * keeps fixed codes only; this check can show the words because its scripts are made up and public.
 */
export function keepRefused(
  fetch: typeof globalThis.fetch,
  script: DebriefScript,
  refused: RefusedAnswers,
): typeof globalThis.fetch {
  return (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    const response = await fetch(input, init);
    if (response.status !== 400 && response.status !== 422) return response;
    const body = (await response
      .clone()
      .json()
      .catch(() => null)) as { error?: { failed_generation?: unknown } } | null;
    const wrote = body?.error?.failed_generation;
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

/** Groq's stand-in for a rehearsal: each turn's own suggestions, whatever the model asked. */
export function perfectAnswers(script: DebriefScript): typeof globalThis.fetch {
  return (async (_input: unknown, init?: RequestInit) => {
    const index = turnAsked(script, init);
    const turn = script.turns[index];
    if (!turn) return new Response("{}", { status: 500 });
    const answer = evalResponse("groq", script, index, turn.expect.map(toolProposal));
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
  /** What Groq refused, as the model wrote it. */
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

export interface QuickReport {
  readonly version: 1;
  readonly createdAt: string;
  readonly model: string;
  readonly effort: QuickEffort;
  /** How long Groq took to answer, without the waits for its limits; null when it never did. */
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
  readonly results: readonly QuickScript[];
  readonly complete: boolean;
  readonly stop: SmokeStop | null;
  readonly calls: number;
  readonly requests: number;
  readonly usage: TokenUsage;
  readonly costUsd: number;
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

export interface QuickReportOptions {
  readonly effort: QuickEffort;
  /** What `timeAnswers` kept. */
  readonly times?: readonly AnswerTime[];
  /** What `keepRefused` kept. */
  readonly refused?: RefusedAnswers;
  readonly before: EvalReport;
  /** The scripts sent with their own words. */
  readonly ownWords: ReadonlySet<string>;
  readonly createdAt: string;
  readonly source: string;
  readonly rehearsal: boolean;
}

export function quickReport(run: SmokeRun, options: QuickReportOptions): QuickReport {
  const results = run.runs.map(({ script, turns }): QuickScript => {
    const actual = turns.map(actualTurn);
    const ownWords = options.ownWords.has(script.id);
    const earlier = options.before.results.find((result) => result.script === script.id);
    return {
      script: script.id,
      words: ownWords ? "script" : "heard",
      turns: script.turns.map((turn, index) => ({
        index,
        heard: turn.heard.biased,
        expected: turn.expect.length,
        outcome: actual[index]?.outcome ?? null,
        proposals: actual[index]?.proposals.length ?? 0,
        cards: turns[index]?.biased.map(quickCard) ?? [],
        problems: turnProblems(turn, actual[index], { exactTranscript: false, measured: false }),
        rejections: actual[index]?.rejections ?? [],
        refused: options.refused?.get(refusedKey(script.id, index)) ?? [],
      })),
      score: scoreDebrief(script.turns, actual).score,
      before: ownWords ? null : (earlier?.score ?? null),
    };
  });
  return {
    version: 1,
    createdAt: options.createdAt,
    model: run.model,
    effort: options.effort,
    answers: answerTimes(options.times ?? []),
    source: options.source,
    rehearsal: options.rehearsal,
    results,
    complete: run.complete,
    stop: run.stop,
    calls: run.calls,
    requests: run.requests,
    usage: run.usage,
    costUsd: run.spentUsd,
    durationMs: run.durationMs,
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

/** For each turn that went wrong, or had an answer refused: the words, the cards, the answers. */
function turnLines(results: readonly QuickScript[]): string[] {
  const lines = results.flatMap(({ script, turns }) =>
    turns.flatMap(({ index, heard, cards, problems, refused }) =>
      problems.length === 0 && refused.length === 0
        ? []
        : [
            `- **${script} turn ${index + 1}**${problems.length === 0 ? " (right in the end)" : ""}, heard ${code(heard, 400)}`,
            ...(cards.length === 0 ? ["  - no cards"] : []),
            ...cards.map((card, at) => `  - card ${at + 1}: ${code(cardText(card), 600)}`),
            ...refused.map((text) => `  - Groq refused: ${code(text, 1_000)}`),
          ],
    ),
  );
  if (lines.length === 0) return [];
  return [
    "",
    "#### What was heard, and the cards that came out",
    "",
    "Only turns with a problem or an answer Groq refused. `quick-report.json` has them all.",
    "",
    ...lines,
  ];
}

export function quickMarkdown(report: QuickReport, beforeName: string): string {
  const compared = report.results.some(({ before }) => before !== null);
  const own = report.results.filter(({ words }) => words === "script").length;
  const lines = [
    `### Quick check on ${report.model}, ${report.effort} effort${report.rehearsal ? ": a rehearsal, not a model's score" : ""}`,
    "",
    ...headlineLines(report.results, beforeName),
    ...(report.complete
      ? []
      : [
          `**It didn't finish: ${report.stop?.detail ?? "a turn went unanswered"}.** Don't compare these totals.`,
          "",
        ]),
    "Text only: no speech, no second witness, no recap. Each script's account was open.",
    "",
    ...(own === 0
      ? []
      : [
          `${own === report.results.length ? "These scripts were" : 'Scripts marked "its own words" were'} sent as written, as if every word had been heard right, with amounts spelled out. Don't compare them with scripts sent as Deepgram heard them.`,
          "",
        ]),
    `| Script | ${["Right", "Asked", "Wrong", "Missed"].map((name) => (compared ? `${name} (before)` : name)).join(" | ")} | Problems | Answers refused on the way |`,
    "|---|---|---|---|---|---|---|",
  ];
  for (const { script, words, turns, score, before } of report.results) {
    const each = (of: (turn: QuickTurn) => readonly string[]) =>
      turns
        .flatMap((turn) => of(turn).map((text) => `turn ${turn.index + 1}: ${text}`))
        .join("; ") || "–";
    lines.push(
      `| ${script}${words === "script" ? " (its own words)" : ""} | ${scoreCells(score, before)} | ${cell(each((turn) => turn.problems))} | ${cell(each((turn) => turn.rejections.map(rejectionText)))} |`,
    );
  }
  const { usage, answers } = report;
  const seconds = (ms: number) => `${(ms / 1_000).toFixed(1)} s`;
  lines.push(
    ...turnLines(report.results),
    "",
    `${report.requests} requests in ${(report.durationMs / 60_000).toFixed(1)} minutes; ${count(usage.inputTokens)} tokens in (${count(usage.cachedInputTokens)} cached), ${count(usage.outputTokens)} out; $${report.costUsd.toFixed(4)} at list price. Answers Groq refused don't report their tokens.`,
    ...(answers
      ? [
          "",
          `Groq took ${seconds(answers.medianMs)} to answer at the median and ${seconds(answers.longestMs)} at the longest, without the waits for its limits.${answers.mostOutputTokens === null ? "" : ` The longest answer used ${count(answers.mostOutputTokens)} tokens, reasoning included; Earshot allows ${count(EXTRACTION_OUTPUT_TOKENS.groq.first)} on the first try.`}`,
        ]
      : []),
    "",
  );
  return lines.join("\n");
}
