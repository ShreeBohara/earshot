// The memory reader eval's cassettes (Phase 7 WP1; ADR 0057): one per question of v1, on both LLM
// adapters, built offline from the fixture's references, with seeded, labelled faults the checks
// must catch. Nothing here makes a network request: scripts/gen-memory-cassettes.ts writes the
// files, and a test regenerates them byte for byte.
//
// Each question's cassette answers with the oracle's call (`./oracle.ts`): the reference answer,
// one citation per source of the first accepted support set, each quoting its turn's supporting
// sentences. Each fault's cassette (`<question>~<fault>`) answers the same request with the oracle's
// call made wrong one way, on a seeded sample of the questions it fits, 10% of them (target):
//
// - `invented_quote`: one citation quotes words its turn doesn't hold (the generator checks).
// - `unknown_turn`: one citation names a label past the prompt's last, quoting a turn the prompt
//   didn't hold: a later turn of the same account when there is one, else another account's.
// - `changed_value`: the answer's first date or amount moves (a date by three days, an amount by a
//   tenth) so no quote holds it. Only on answers whose quotes hold one value of that kind, so the
//   new value can't pass as derived from two.
// - `no_citations`: the reference answer with no citations.
// - `extra_citation`: the oracle's call plus a citation of a turn in the prompt that no accepted
//   support set holds, quoting its first sentence. Code can't tell this one: the quote is real.
//   The scorer must fail its question for an unsupported citation.
//
// The checks catch the first four: the fault doesn't survive into the checked answer. Labels are in
// cassettes/memory/seeded.json.
import { LLM_MODELS } from "@earshot/agent";
import {
  answerValues,
  checkAnswer,
  comparable,
  locateInText,
  quoteValues,
  sameValue,
  valueKey,
} from "@earshot/agent/memory/checks";
import {
  CASSETTE_VERSION,
  type Cassette,
  type CassetteFile,
  memoryResponse,
  memoryTokens,
  recordMemory,
} from "@earshot/agent/testing";
import type { LlmProvider } from "@earshot/core";
import type { TimelineSource } from "@earshot/understanding/timeline";
import { z } from "zod";
import { createRng, subSeed } from "../../channel/rng";
import { EVAL_PROVIDERS } from "../../generate";
import { oracleAnswer, sentenceSpans, type ToolAnswer } from "./oracle";
import {
  type FixtureQuestion,
  fixtureSources,
  type MemoryFixture,
  preparedQuestion,
  questionInput,
} from "./questions";

/** The memory eval's seed: SHA-256's first initial hash word. */
export const MEMORY_SEED = 0x6a09e667;
/** The share of the questions each fault fits that get it (target). */
export const MEMORY_FAULT_RATE = 0.1;
export const MEMORY_LABELS_VERSION = 1;

export const MEMORY_FAULT_KINDS = [
  "invented_quote",
  "unknown_turn",
  "changed_value",
  "no_citations",
  "extra_citation",
] as const;
export type MemoryFaultKind = (typeof MEMORY_FAULT_KINDS)[number];

const ToolCitation = z.strictObject({ turn: z.string().min(1), quote: z.string().min(1) });

export const MemoryFault = z.strictObject({
  question: z.string().min(1),
  fault: z.enum(MEMORY_FAULT_KINDS),
  /** Who must catch it: the checks in code, or (an extra citation of a real turn) the scorer. */
  caughtBy: z.enum(["checks", "scorer"]),
  /** The citation the fault is in, by its position in `output.citations`; null for the answer's. */
  citation: z.int().nonnegative().nullable(),
  /** The tool call the fault's cassette makes. */
  output: z.strictObject({
    answer: z.string().min(1).nullable(),
    citations: z.array(ToolCitation),
  }),
});
export type MemoryFault = z.infer<typeof MemoryFault>;

export const MemoryLabels = z.strictObject({
  version: z.literal(MEMORY_LABELS_VERSION),
  seed: z.int(),
  rate: z.number(),
  /** How many questions each fault was drawn from. */
  eligible: z.strictObject({
    invented_quote: z.int().nonnegative(),
    unknown_turn: z.int().nonnegative(),
    changed_value: z.int().nonnegative(),
    no_citations: z.int().nonnegative(),
    extra_citation: z.int().nonnegative(),
  }),
  faults: z.array(MemoryFault),
});
export type MemoryLabels = z.infer<typeof MemoryLabels>;

/** The cassette name of a question's fault. */
export function faultCassetteName(question: string, fault: MemoryFaultKind): string {
  return `${question}~${fault}`;
}

/** Statements a model invents: the generator checks each is not in the turn it's pinned on. */
const INVENTED: readonly string[] = [
  "the board approved the full amount on the spot",
  "procurement confirmed the order in writing yesterday",
  "they signed the renewal before the call ended",
  "legal waived the security review for this quarter",
  "the champion said the budget has no ceiling",
  "we agreed to ship the hardware next Tuesday",
];

const DAY_MS = 86_400_000;
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const isDigit = (code: number) => code >= 48 && code <= 57;

/** An ISO date (`2027-01-22`) or a month and day (`March 14`) moved by `days`, in its own format. */
function shiftDate(text: string, days: number): string | null {
  if (text.length === 10 && text.charAt(4) === "-" && text.charAt(7) === "-") {
    const time = Date.parse(`${text}T00:00:00Z`);
    if (!Number.isFinite(time)) return null;
    return new Date(time + days * DAY_MS).toISOString().slice(0, 10);
  }
  const [name, day, ...rest] = text.split(" ");
  const month = MONTHS.indexOf(name ?? "");
  if (month < 0 || rest.length > 0 || !day || ![...day].every((c) => isDigit(c.charCodeAt(0)))) {
    return null;
  }
  // A year that isn't a leap year, so February 29 never comes up.
  const moved = new Date(Date.UTC(2027, month, Number(day)) + days * DAY_MS);
  return `${MONTHS[moved.getUTCMonth()]} ${moved.getUTCDate()}`;
}

/** An amount's words with its number moved by a tenth (at least 1): `6000` → `6600`. */
function shiftAmount(text: string, reading: number): string | null {
  let start = 0;
  while (start < text.length && !isDigit(text.charCodeAt(start))) start++;
  let end = start;
  while (end < text.length && isDigit(text.charCodeAt(end))) end++;
  if (end === start || text.slice(start, end) !== String(reading)) return null;
  const moved = reading + Math.max(1, Math.round(reading / 10));
  return `${text.slice(0, start)}${moved}${text.slice(end)}`;
}

/** Where a fault can go on one question, and what it needs: the prompt, the oracle's call. */
interface Site {
  readonly question: FixtureQuestion;
  readonly turns: ReturnType<typeof preparedQuestion>["prompt"]["turns"];
  readonly oracle: ToolAnswer;
}

/** The oracle's answer with its first value moved so no quote holds it, or null where that can't be. */
function changedValue(site: Site): string | null {
  const answer = site.oracle.answer;
  if (answer === null) return null;
  const value = answerValues(answer, site.question.asOf)[0];
  if (!value) return null;
  const byLabel = new Map(site.turns.map((turn) => [turn.label, turn.source]));
  const quoted = site.oracle.citations.flatMap((citation) => {
    const source = byLabel.get(citation.turn);
    const found = source ? locateInText(citation.quote, source.text) : null;
    return source && found ? quoteValues(source.text, found.span, source.recordedAt) : [];
  });
  const kinds = new Set(quoted.filter((quote) => comparable(value, quote)).map(valueKey));
  if (kinds.size !== 1) return null;
  const moved =
    value.kind === "date"
      ? shiftDate(value.text, 3)
      : shiftAmount(value.text, value.readings[0] ?? Number.NaN);
  if (moved === null) return null;
  const next = `${answer.slice(0, value.start)}${moved}${answer.slice(value.end)}`;
  const [changed] = answerValues(next, site.question.asOf);
  if (!changed || quoted.some((quote) => sameValue(changed, quote))) return null;
  return next;
}

/** Prompt turns no accepted support set holds: real, eligible, and irrelevant to the answer. */
function irrelevantTurns(site: Site): Site["turns"] {
  const relevant = new Set(site.question.expected.support.flat());
  return site.turns.filter((turn) => !relevant.has(turn.source.id));
}

/** Turns the prompt didn't hold: the account's later ones first, then other accounts'. */
function outsideTurns(site: Site, sources: readonly TimelineSource[]): TimelineSource[] {
  const shown = new Set(site.turns.map((turn) => turn.source.id));
  const outside = sources.filter((source) => !shown.has(source.id));
  const later = outside.filter((source) => source.accountId === site.question.accountId);
  return later.length > 0
    ? later
    : outside.filter((source) => source.accountId !== site.question.accountId);
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The first sentence of a turn's text, or all of it. */
function firstSentence(text: string): string {
  const [first] = sentenceSpans(text);
  return first ? text.slice(first[0], first[1]) : text;
}

/** Chooses each fault's questions by a seeded shuffle and writes each faulty call. */
export function seedMemoryFaults(fixture: MemoryFixture): MemoryLabels {
  const sources = fixtureSources(fixture);
  const sites: Site[] = [...fixture.questions.values()]
    .sort(byId)
    .filter((question) => question.expected.answer !== null)
    .map((question) => {
      const turns = preparedQuestion(sources, question).prompt.turns;
      return { question, turns, oracle: oracleAnswer(question, turns) };
    });
  const fits: Record<MemoryFaultKind, (site: Site) => boolean> = {
    invented_quote: () => true,
    unknown_turn: (site) => outsideTurns(site, sources).length > 0,
    changed_value: (site) => changedValue(site) !== null,
    no_citations: () => true,
    extra_citation: (site) => irrelevantTurns(site).length > 0,
  };
  const eligible = {} as Record<MemoryFaultKind, number>;
  const faults: MemoryFault[] = [];
  for (const kind of MEMORY_FAULT_KINDS) {
    const candidates = sites.filter(fits[kind]);
    eligible[kind] = candidates.length;
    const count = Math.round(MEMORY_FAULT_RATE * candidates.length);
    const chosen = createRng(subSeed(MEMORY_SEED, kind))
      .shuffle(candidates)
      .slice(0, count)
      .sort((a, b) => byId(a.question, b.question));
    const rng = createRng(subSeed(MEMORY_SEED, `${kind}:values`));
    for (const site of chosen) faults.push(writeFault(kind, site, sources, rng));
  }
  return {
    version: MEMORY_LABELS_VERSION,
    seed: MEMORY_SEED,
    rate: MEMORY_FAULT_RATE,
    eligible,
    faults,
  };
}

function writeFault(
  kind: MemoryFaultKind,
  site: Site,
  sources: readonly TimelineSource[],
  rng: ReturnType<typeof createRng>,
): MemoryFault {
  const { oracle } = site;
  const answer = oracle.answer as string;
  const base = { question: site.question.id, fault: kind, caughtBy: "checks" as const };
  const withCitation = (index: number, citation: ToolAnswer["citations"][number]) => ({
    answer,
    citations: oracle.citations.map((item, at) => (at === index ? citation : item)),
  });
  switch (kind) {
    case "invented_quote": {
      const index = rng.int(0, oracle.citations.length - 1);
      const cited = oracle.citations[index] as ToolAnswer["citations"][number];
      const source = site.turns.find((turn) => turn.label === cited.turn)?.source;
      const quote = rng.pick(
        INVENTED.filter((text) => !source || !locateInText(text, source.text)),
      );
      return { ...base, citation: index, output: withCitation(index, { turn: cited.turn, quote }) };
    }
    case "unknown_turn": {
      const index = rng.int(0, oracle.citations.length - 1);
      const outside = rng.pick(outsideTurns(site, sources));
      const turn = `T${site.turns.length + rng.int(1, 3)}`;
      return {
        ...base,
        citation: index,
        output: withCitation(index, { turn, quote: firstSentence(outside.text) }),
      };
    }
    case "changed_value":
      return {
        ...base,
        citation: null,
        output: { answer: changedValue(site) as string, citations: [...oracle.citations] },
      };
    case "no_citations":
      return { ...base, citation: null, output: { answer, citations: [] } };
    case "extra_citation": {
      const extra = rng.pick(irrelevantTurns(site));
      const citations = [...oracle.citations];
      const index = rng.int(0, citations.length);
      citations.splice(index, 0, { turn: extra.label, quote: firstSentence(extra.source.text) });
      return { ...base, caughtBy: "scorer", citation: index, output: { answer, citations } };
    }
  }
}

/** The labels file's bytes: two-space JSON, one fault per line inside it. */
export function serializeMemoryLabels(labels: MemoryLabels): string {
  const { faults, ...header } = labels;
  const head = JSON.stringify(header, null, 2).slice(0, -2);
  const lines = faults.map((fault) => `    ${JSON.stringify(fault)}`);
  return `${head},\n  "faults": [\n${lines.join(",\n")}\n  ]\n}\n`;
}

/** What the checks make of a call on a question: answered or abstained. */
function expectedStatus(output: ToolAnswer, site: Pick<Site, "turns" | "question">) {
  return checkAnswer({ output, turns: site.turns, asOf: site.question.asOf }).answer.status;
}

async function record(
  provider: LlmProvider,
  name: string,
  description: string,
  sources: readonly TimelineSource[],
  question: FixtureQuestion,
  output: ToolAnswer,
): Promise<Cassette> {
  const { prompt } = preparedQuestion(sources, question);
  const tokens = memoryTokens(prompt.instructions.length + prompt.prompt.length, {
    answer: output.answer,
    citations: [...output.citations],
  });
  const { cassette } = await recordMemory({
    name,
    description,
    provider,
    input: questionInput(sources, question),
    responses: [memoryResponse(provider, output, tokens, name)],
    expect: {
      status: expectedStatus(output, { turns: prompt.turns, question }),
      attempts: 1,
    },
  });
  return cassette;
}

/** Both providers' cassette files: every question's oracle call, then every labelled fault. */
export async function generateMemoryCassettes(
  fixture: MemoryFixture,
  labels: MemoryLabels,
): Promise<Record<LlmProvider, CassetteFile>> {
  const sources = fixtureSources(fixture);
  const questions = [...fixture.questions.values()].sort(byId);
  const files = {} as Record<LlmProvider, CassetteFile>;
  for (const provider of EVAL_PROVIDERS) {
    const cassettes: Record<string, Cassette> = {};
    for (const question of questions) {
      const { prompt } = preparedQuestion(sources, question);
      cassettes[question.id] = await record(
        provider,
        question.id,
        `The oracle's answer to ${question.id}: the reference answer, citing its first support set.`,
        sources,
        question,
        oracleAnswer(question, prompt.turns),
      );
    }
    for (const fault of labels.faults) {
      const question = fixture.questions.get(fault.question);
      if (!question) throw new Error(`no question ${fault.question}`);
      const name = faultCassetteName(fault.question, fault.fault);
      cassettes[name] = await record(
        provider,
        name,
        `Seeded fault (${fault.fault}) on ${fault.question}, for the ${fault.caughtBy} to catch.`,
        sources,
        question,
        fault.output,
      );
    }
    files[provider] = {
      version: CASSETTE_VERSION,
      provider,
      model: LLM_MODELS[provider],
      source: "hand-made",
      cassettes,
    };
  }
  return files;
}
