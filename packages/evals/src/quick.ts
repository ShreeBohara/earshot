// The quick live check (docs/live-run.md): the live eval's debriefs as text on a live Groq model,
// with no browser, speech, or recap, to see in minutes what a change to Earshot does to the score.
//
// - It sends the words speech-to-text heard in an earlier live run (`baselines/live-<date>.report.json`),
//   so that run is the "before", and a different score is Earshot's doing or the model's.
// - The turns go through the smoke eval's runner (`runSmoke`): the real extractor, linker and checks.
//   `scoreDebrief` and `turnProblems` score them, as they score the live eval.
// - It keeps to Groq's free plan by what each answer used, not by a fixed wait, and sits out a 429
//   itself, so a rate limit can't cost a suggestion.
// - It can ask a bigger model. That's for this check only: the product offers what `LLM_MODELS` has.
import { LLM_MODELS, type TokenUsage } from "@earshot/agent";
import type { ModelRejection, TurnOutcome } from "@earshot/core";
import { priceLlm } from "@earshot/voice/prices";
import { type ActualTurn, actualProposal, turnProblems } from "./check";
import { evalResponse, toolProposal } from "./generate";
import { GROQ_FREE_PLAN, LIVE_ESTIMATE, TUNED_SCRIPTS } from "./live";
import type { EvalReport } from "./report";
import type { DebriefScript } from "./schema";
import { turnTranscript } from "./session";
import type { SmokeRun, SmokeStop } from "./smoke";
import type { TurnRun } from "./understanding/run";
import { type DebriefScore, scoreDebrief } from "./understanding/score";

/** Both have the same free limits and take strict schemas (Groq's docs, 2026-12-22). */
export const QUICK_MODELS = [LLM_MODELS.groq, "openai/gpt-oss-120b"] as const;
export type QuickModel = (typeof QUICK_MODELS)[number];

export function parseQuickModel(text: string | undefined): QuickModel {
  const wanted = text?.trim() || LLM_MODELS.groq;
  const model = QUICK_MODELS.find((candidate) => candidate === wanted);
  if (!model) throw new Error(`--model is ${QUICK_MODELS.join(" or ")}, not "${wanted}"`);
  return model;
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
export function estimateQuick(scripts: readonly DebriefScript[], model: QuickModel): QuickEstimate {
  const { inputTokensPerTurn, outputTokensPerTurn, safetyFactor } = LIVE_ESTIMATE;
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

/** The `fetch` the extractor gets when another model answers: the same request, that model's name. */
export function askModel(fetch: typeof globalThis.fetch, model: string): typeof globalThis.fetch {
  return (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    if (typeof init?.body !== "string") throw new TypeError("expected a JSON request body");
    return fetch(input, { ...init, body: JSON.stringify({ ...JSON.parse(init.body), model }) });
  }) as typeof globalThis.fetch;
}

/** Groq's stand-in for a rehearsal: each turn's own suggestions, whatever the model asked. */
export function perfectAnswers(script: DebriefScript): typeof globalThis.fetch {
  return (async (_input: unknown, init?: RequestInit) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: { content?: unknown }[] };
    const asked = JSON.stringify(messages.at(-1));
    const index = script.turns.findIndex((turn) =>
      asked.includes(JSON.stringify(turnTranscript({ text: turn.heard.biased })).slice(1, -1)),
    );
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

/** Groq holds a request's whole output allowance (3,072 tokens) while it runs, and its prompt. */
const TOKENS_HELD = LIVE_ESTIMATE.inputTokensPerTurn + 3_072;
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
  const held = Math.min(TOKENS_HELD, tokensPerMinute);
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

export interface QuickTurn {
  readonly index: number;
  readonly expected: number;
  /** Null when the run stopped before this turn. */
  readonly outcome: TurnOutcome | null;
  readonly proposals: number;
  readonly problems: readonly string[];
  /** Why answers were refused on the way, as fixed codes: never the model's words. */
  readonly rejections: readonly ModelRejection[];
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
  };
}

export interface QuickReportOptions {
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
        expected: turn.expect.length,
        outcome: actual[index]?.outcome ?? null,
        proposals: actual[index]?.proposals.length ?? 0,
        problems: turnProblems(turn, actual[index], { exactTranscript: false, measured: false }),
        rejections: turns[index]?.completed?.rejections ?? [],
      })),
      score: scoreDebrief(script.turns, actual).score,
      before: ownWords ? null : (earlier?.score ?? null),
    };
  });
  return {
    version: 1,
    createdAt: options.createdAt,
    model: run.model,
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

/** `field: rule`, with who refused it: Groq before Earshot saw it, or Earshot's own checks. */
export function rejectionText({ by, field, rule }: ModelRejection): string {
  return `${by === "provider" ? "Groq" : "Earshot"} refused ${field ?? "the answer"} (${rule})`;
}

const COUNTS = ["right", "asked", "wrong", "missed"] as const;
const count = (n: number) => n.toLocaleString("en-US");
const cell = (text: string) =>
  text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\s+/g, " ");

function totals(scores: readonly DebriefScore[]): string {
  const sum = (key: keyof DebriefScore) => scores.reduce((total, score) => total + score[key], 0);
  return `${sum("right")} of ${sum("expected")} right, ${sum("asked")} asked, ${sum("wrong")} wrong, ${sum("missed")} missed`;
}

export function quickMarkdown(report: QuickReport, beforeName: string): string {
  const untuned = report.results.filter((result) => !TUNED_SCRIPTS.includes(result.script));
  const compared = untuned.flatMap((result) => (result.before ? [result.before] : []));
  const lines = [
    `### Quick check on ${report.model}${report.rehearsal ? ": a rehearsal, not a model's score" : ""}`,
    "",
    `**Without ${TUNED_SCRIPTS.join(", ")}: ${totals(untuned.map((result) => result.score))}.**`,
    ...(compared.length > 0 && compared.length === untuned.length
      ? [`Before (${beforeName}): ${totals(compared)}.`]
      : []),
    "",
    ...(report.complete
      ? []
      : [
          `**It didn't finish: ${report.stop?.detail ?? "a turn went unanswered"}.** Don't compare these totals.`,
          "",
        ]),
    "Text only: no speech, no second witness, no recap. Each script's account was open.",
    "",
    "| Script | Right (before) | Asked (before) | Wrong (before) | Missed (before) | Problems | Answers refused on the way |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const { script, words, turns, score, before } of report.results) {
    const counts = COUNTS.map((key) => {
      const now = key === "right" ? `${score.right} of ${score.expected}` : `${score[key]}`;
      return before ? `${now} (${before[key]})` : now;
    });
    const each = (of: (turn: QuickTurn) => readonly string[]) =>
      turns
        .flatMap((turn) => of(turn).map((text) => `turn ${turn.index + 1}: ${text}`))
        .join("; ") || "–";
    lines.push(
      `| ${script}${words === "script" ? " (its own words)" : ""} | ${counts.join(" | ")} | ${cell(each((turn) => turn.problems))} | ${cell(each((turn) => turn.rejections.map(rejectionText)))} |`,
    );
  }
  const { usage } = report;
  lines.push(
    "",
    `${report.requests} requests in ${(report.durationMs / 60_000).toFixed(1)} minutes; ${count(usage.inputTokens)} tokens in (${count(usage.cachedInputTokens)} cached), ${count(usage.outputTokens)} out; $${report.costUsd.toFixed(4)} at list price. Answers Groq refused don't report their tokens.`,
    "",
  );
  return lines.join("\n");
}
