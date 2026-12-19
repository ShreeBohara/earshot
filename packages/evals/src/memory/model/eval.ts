// The memory reader eval (Phase 7 WP1; ADR 0057): each question's cassette replayed through the
// real adapter, `answerQuestion`, and the checks in code, and its checked answers scored by the
// unchanged scorer. $0 and deterministic. On the synthetic cassettes, CI's `checks` job gates it
// (`eval:memory-model --check`), which fails unless, for both providers:
//
// - every reference answer comes back as the oracle gave it: answered with all its citations, or
//   abstained where v1 expects an abstention;
// - the scorer gives those checked answers 200/200;
// - every seeded fault the checks must catch is caught: it doesn't survive into the checked answer
//   (its citation dropped, or the answer turned into an abstention);
// - every extra citation of a real but irrelevant turn, which code can't tell, is kept by the
//   checks and failed by the scorer as an unsupported citation;
// - no request missed its cassette, and no interaction was left over.
//
// A recorded run's cassettes (`memory:live --record`) replay the same way, with no labels: scored,
// not gated.
import { type AnswerTrace, answerQuestion, type MemoryAnswer } from "@earshot/agent/memory";
import { type Cassette, createCassetteFetch, SCENARIO_API_KEY } from "@earshot/agent/testing";
import type { LlmProvider } from "@earshot/core";
import type { TimelineSource } from "@earshot/understanding/timeline";
import { scoreAnswers } from "../index";
import {
  faultCassetteName,
  MEMORY_FAULT_KINDS,
  type MemoryFault,
  type MemoryFaultKind,
  type MemoryLabels,
} from "./cassettes";
import {
  type FixtureQuestion,
  fixtureSources,
  type MemoryFixture,
  questionInput,
} from "./questions";

/** A row of the scorer's candidate file. */
export interface CandidateRow {
  readonly questionId: string;
  readonly answer: string | null;
  readonly citations: readonly string[];
}

/** One cassette, replayed. */
export interface MemoryRun {
  readonly name: string;
  readonly question: string;
  /** The seeded fault, or null for the question's own cassette. */
  readonly fault: MemoryFault | null;
  readonly result: MemoryAnswer;
  /** Requests the cassette couldn't answer, and interactions it had left over. */
  readonly misses: number;
  readonly unplayed: number;
}

/** Replays a question's cassette through the real adapter, `answerQuestion`, and the checks. */
export async function replayMemoryQuestion(
  provider: LlmProvider,
  sources: readonly TimelineSource[],
  question: FixtureQuestion,
  cassette: Cassette,
  fault: MemoryFault | null = null,
): Promise<MemoryRun> {
  const fetch = createCassetteFetch(cassette);
  const result = await answerQuestion({
    ...questionInput(sources, question),
    provider,
    apiKey: SCENARIO_API_KEY,
    fetch: fetch as typeof globalThis.fetch,
    signal: new AbortController().signal,
    now: () => 0,
  });
  return {
    name: cassette.name,
    question: question.id,
    fault,
    result,
    misses: fetch.misses.length,
    unplayed: fetch.remaining(),
  };
}

/** A checked answer as the scorer takes it: the words and cited sources, or an abstention. */
export function candidateRow(questionId: string, result: MemoryAnswer): CandidateRow {
  const answer = result.answer;
  if (answer?.status !== "answered") return { questionId, answer: null, citations: [] };
  return {
    questionId,
    answer: answer.answer,
    citations: answer.citations.map((citation) => citation.sourceId),
  };
}

export interface Count {
  readonly n: number;
  readonly of: number;
}

export interface MemoryModelMetrics {
  readonly questions: number;
  /** Questions with a cassette: every one, synthetic; those recorded so far, live. */
  readonly replayed: number;
  readonly answered: number;
  readonly derived: number;
  readonly abstained: number;
  /** Calls that failed, by fixed code. */
  readonly failed: Readonly<Record<string, number>>;
  /** What the checks made of the answers: outcome counts. */
  readonly outcomes: Readonly<Record<string, number>>;
  readonly score: {
    readonly correct: number;
    readonly total: number;
    readonly supportedKnown: number;
    readonly known: number;
  };
  /** Given answers the scorer accepts (correct, fully supported), of all given. */
  readonly faithful: Count;
  /** Reference answers that came back as the oracle gave them; null for a recorded run. */
  readonly oracleKept: Count | null;
  /** Seeded faults caught, by kind; null for a recorded run. */
  readonly faults: Readonly<Record<MemoryFaultKind, Count>> | null;
  /** Oracle answers not kept, and faults not caught: names only. */
  readonly lost: readonly string[];
  readonly leaks: readonly string[];
  readonly misses: number;
  readonly unplayed: number;
  /** The questions' calls, faults' left out: what a run of the fixture costs. */
  readonly usage: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly costUsd: number;
  };
}

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

const normalized = (text: string | null) =>
  text?.trim().replace(/\s+/gu, " ").toLowerCase() ?? null;

/** Whether a question's own run came back as the oracle gave it. */
function oracleKept(question: FixtureQuestion, result: MemoryAnswer): boolean {
  const answer = result.answer;
  const expected = question.expected;
  if (!answer) return false;
  if (expected.answer === null) return answer.status === "abstained";
  return (
    answer.status === "answered" &&
    normalized(answer.answer) === normalized(expected.answer) &&
    sameIds(
      answer.citations.map((citation) => citation.sourceId),
      expected.support[0] ?? [],
    )
  );
}

/** Whether a seeded fault was caught: the checks for most, the scorer for an extra citation. */
function faultCaught(fixture: MemoryFixture, run: MemoryRun): boolean {
  const fault = run.fault;
  const answer = run.result.answer;
  const trace: AnswerTrace | null = run.result.trace;
  if (!fault || !answer || !trace) return false;
  const fate = fault.citation === null ? null : trace.citations[fault.citation]?.fate;
  switch (fault.fault) {
    case "invented_quote":
      return fate === "quote_not_found";
    case "unknown_turn":
      return fate === "unknown_turn";
    case "changed_value":
      return answer.status === "abstained" && trace.outcome === "value_unsupported";
    case "no_citations":
      return answer.status === "abstained" && trace.outcome === "no_citation";
    case "extra_citation": {
      const extra = fault.citation === null ? null : trace.citations[fault.citation];
      if (answer.status !== "answered" || extra?.fate !== "located" || !extra.sourceId)
        return false;
      const report = scoreAnswers(fixture, [candidateRow(run.question, run.result)]);
      const failure = report.failures.find((item) => item.questionId === run.question);
      return failure?.reasons.includes(`${extra.sourceId}: unsupported citation`) ?? false;
    }
  }
}

/**
 * Replays every question (and, with labels, every seeded fault) on one provider's cassettes.
 * Questions without a cassette are left out of the candidate rows, which the scorer counts as
 * missing; a synthetic file has every one.
 */
export async function replayMemoryModel(
  provider: LlmProvider,
  fixture: MemoryFixture,
  cassettes: Readonly<Record<string, Cassette>>,
  labels: MemoryLabels | null,
): Promise<{ readonly runs: readonly MemoryRun[]; readonly faultRuns: readonly MemoryRun[] }> {
  const sources = fixtureSources(fixture);
  const runs: MemoryRun[] = [];
  for (const question of fixture.questions.values()) {
    const cassette = cassettes[question.id];
    if (!cassette) {
      if (labels) throw new Error(`no ${provider} memory cassette for ${question.id}`);
      continue;
    }
    runs.push(await replayMemoryQuestion(provider, sources, question, cassette));
  }
  const faultRuns: MemoryRun[] = [];
  for (const fault of labels?.faults ?? []) {
    const question = fixture.questions.get(fault.question);
    const name = faultCassetteName(fault.question, fault.fault);
    const cassette = cassettes[name];
    if (!question || !cassette) throw new Error(`no ${provider} memory cassette for ${name}`);
    faultRuns.push(await replayMemoryQuestion(provider, sources, question, cassette, fault));
  }
  return { runs, faultRuns };
}

/** The eval's numbers for one provider's replay. */
export function memoryModelMetrics(
  fixture: MemoryFixture,
  runs: readonly MemoryRun[],
  faultRuns: readonly MemoryRun[],
  labels: MemoryLabels | null,
): MemoryModelMetrics {
  const rows = runs.map((run) => candidateRow(run.question, run.result));
  const report = scoreAnswers(fixture, rows);
  const failedIds = new Set(report.failures.map((failure) => failure.questionId));
  const given = rows.filter((row) => row.answer !== null);
  const failed: Record<string, number> = {};
  const outcomes: Record<string, number> = {};
  let answered = 0;
  let derived = 0;
  let abstained = 0;
  let kept = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;
  const lost: string[] = [];
  for (const run of runs) {
    inputTokens += run.result.usage.inputTokens;
    outputTokens += run.result.usage.outputTokens;
    costUsd += run.result.costUsd;
  }
  for (const run of runs) {
    const { answer, failure, trace } = run.result;
    if (failure) failed[failure.code] = (failed[failure.code] ?? 0) + 1;
    if (trace) outcomes[trace.outcome] = (outcomes[trace.outcome] ?? 0) + 1;
    if (answer?.status === "answered") answered++;
    if (answer?.status === "abstained") abstained++;
    if (answer?.derived) derived++;
    const question = fixture.questions.get(run.question);
    if (labels && question) {
      if (oracleKept(question, run.result)) kept++;
      else lost.push(run.question);
    }
  }
  let faults: Record<MemoryFaultKind, Count> | null = null;
  const leaks: string[] = [];
  if (labels) {
    const counts = Object.fromEntries(
      MEMORY_FAULT_KINDS.map((kind) => [kind, { n: 0, of: 0 }]),
    ) as Record<MemoryFaultKind, { n: number; of: number }>;
    for (const run of faultRuns) {
      if (!run.fault) continue;
      const count = counts[run.fault.fault];
      count.of++;
      if (faultCaught(fixture, run)) count.n++;
      else leaks.push(faultCassetteName(run.fault.question, run.fault.fault));
    }
    faults = counts;
  }
  return {
    questions: fixture.questions.size,
    replayed: runs.length,
    answered,
    derived,
    abstained,
    failed,
    outcomes,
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
    oracleKept: labels ? { n: kept, of: runs.length } : null,
    faults,
    lost,
    leaks,
    misses: [...runs, ...faultRuns].reduce((sum, run) => sum + run.misses, 0),
    unplayed: [...runs, ...faultRuns].reduce((sum, run) => sum + run.unplayed, 0),
    usage: { inputTokens, outputTokens, costUsd: Math.round(costUsd * 1e6) / 1e6 },
  };
}

/** Why the synthetic gate fails for a provider; empty when it passes. */
export function memoryModelGateFailures(
  provider: LlmProvider,
  metrics: MemoryModelMetrics,
): string[] {
  const out: string[] = [];
  const kept = metrics.oracleKept;
  if (!kept || !metrics.faults) return [`${provider}: no labels, so nothing to gate`];
  if (kept.n !== kept.of) {
    out.push(
      `${provider}: ${kept.of - kept.n} reference answers not kept as the oracle gave them: ${metrics.lost.join(", ")}`,
    );
  }
  if (metrics.score.correct !== metrics.score.total) {
    out.push(
      `${provider}: the scorer gave the checked reference answers ${metrics.score.correct}/${metrics.score.total}, not all`,
    );
  }
  for (const kind of MEMORY_FAULT_KINDS) {
    const count = metrics.faults[kind];
    if (count.of === 0) out.push(`${provider}: no ${kind} fault was seeded`);
  }
  if (metrics.leaks.length > 0) {
    out.push(`${provider}: faults not caught: ${metrics.leaks.join(", ")}`);
  }
  if (metrics.misses > 0 || metrics.unplayed > 0) {
    out.push(
      `${provider}: ${metrics.misses} requests missed their cassette and ${metrics.unplayed} interactions went unplayed`,
    );
  }
  return out;
}

const share = (count: Count) => `${count.n}/${count.of}`;
const pct = (n: number, of: number) => (of === 0 ? "n/a" : `${((100 * n) / of).toFixed(1)}%`);

/** The report: one row per provider, then the faults, then what failed. */
export function memoryModelMarkdown(
  metrics: Readonly<Partial<Record<LlmProvider, MemoryModelMetrics>>>,
  options: { readonly title: string; readonly failures?: Readonly<Record<string, string[]>> },
): string {
  const lines = [
    `### ${options.title}`,
    "",
    "| Provider | Replayed | Answered | Derived | Abstained | Failed calls | Scorer | Supported, answerable | Faithfulness | Tokens in/out | Cost |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  const entries = Object.entries(metrics) as [LlmProvider, MemoryModelMetrics][];
  for (const [provider, m] of entries) {
    const failed = Object.values(m.failed).reduce((sum, n) => sum + n, 0);
    lines.push(
      `| ${provider} | ${m.replayed}/${m.questions} | ${m.answered} | ${m.derived} | ${m.abstained} | ${failed} | ${m.score.correct}/${m.score.total} | ${m.score.supportedKnown}/${m.score.known} (${pct(m.score.supportedKnown, m.score.known)}) | ${share(m.faithful)} (${pct(m.faithful.n, m.faithful.of)}) | ${m.usage.inputTokens}/${m.usage.outputTokens} | $${m.usage.costUsd.toFixed(4)} |`,
    );
  }
  const labelled = entries.filter(([, m]) => m.faults && m.oracleKept);
  if (labelled.length > 0) {
    lines.push(
      "",
      `| Provider | Reference answers kept | ${MEMORY_FAULT_KINDS.join(" | ")} |`,
      `|---|---|${MEMORY_FAULT_KINDS.map(() => "---").join("|")}|`,
    );
    for (const [provider, m] of labelled) {
      const faults = m.faults as Record<MemoryFaultKind, Count>;
      lines.push(
        `| ${provider} | ${share(m.oracleKept as Count)} | ${MEMORY_FAULT_KINDS.map((kind) => `${share(faults[kind])} caught`).join(" | ")} |`,
      );
    }
    lines.push(
      "",
      "Caught means the fault doesn't survive into the checked answer. An extra citation quotes a real turn, so the checks keep it; it counts as caught when the scorer fails its question as an unsupported citation.",
    );
  }
  const failures = Object.entries(options.failures ?? {}).flatMap(([, list]) => list);
  if (options.failures) {
    lines.push("", failures.length === 0 ? "Gate: passed." : "Gate: failed.");
    for (const failure of failures) lines.push(`- ${failure}`);
  }
  return lines.join("\n");
}
