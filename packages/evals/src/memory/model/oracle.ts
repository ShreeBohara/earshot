// The memory reader eval's oracle (Phase 7 WP1; ADR 0057): the `submit_answer` call a perfect model
// would make on a v1 question, built from the fixture's references alone. Pure.
//
// - The answer is the reference answer; null for an unanswerable question, with no citations.
// - One citation per source of the first accepted support set, in prompt order, under the label
//   the prompt gives that turn.
// - Each citation quotes its turn's supporting sentence or sentences: for an answer with a date or
//   an amount, the sentences holding the same value, or else (a derived answer) the sentences
//   holding values of that kind; for any other answer, the sentences sharing a word with it. The
//   quote runs from the first such sentence to the last, so it is the turn's own words; the whole
//   turn when no sentence qualifies.
//
// The rules read only the reference answer and the turns' words, the same way for every question.
import {
  answerValues,
  type MemoryValue,
  quoteValues,
  sameValue,
} from "@earshot/agent/memory/checks";
import { lexicalTokens, type TimelineSource } from "@earshot/understanding/timeline";

/** A `submit_answer` input: what the oracle, or a seeded fault, makes the model say. */
export interface ToolAnswer {
  readonly answer: string | null;
  readonly citations: readonly { readonly turn: string; readonly quote: string }[];
}

/** A question as the oracle reads it. */
export interface OracleQuestion {
  readonly id: string;
  readonly asOf: string;
  readonly expected: { readonly answer: string | null; readonly support: readonly string[][] };
}

/** A prompt's turn: its label and source. */
export interface PromptTurn {
  readonly label: string;
  readonly source: TimelineSource;
}

const isSpace = (code: number) => code === 32 || code === 9 || code === 10 || code === 13;
const isStop = (code: number) => code === 46 || code === 33 || code === 63;

/**
 * A text's sentences as `[start, end)` spans: each ends after a run of `.`, `!` or `?` followed by
 * whitespace or the end, and starts at its first non-space character. A scan, not a regex.
 */
export function sentenceSpans(text: string): [number, number][] {
  const spans: [number, number][] = [];
  let start = 0;
  while (start < text.length && isSpace(text.charCodeAt(start))) start++;
  for (let i = start; i < text.length; i++) {
    if (!isStop(text.charCodeAt(i))) continue;
    let end = i + 1;
    while (end < text.length && isStop(text.charCodeAt(end))) end++;
    if (end < text.length && !isSpace(text.charCodeAt(end))) {
      i = end - 1;
      continue;
    }
    spans.push([start, end]);
    start = end;
    while (start < text.length && isSpace(text.charCodeAt(start))) start++;
    i = start - 1;
  }
  let end = text.length;
  while (end > start && isSpace(text.charCodeAt(end - 1))) end--;
  if (end > start) spans.push([start, end]);
  return spans;
}

/** Words too common to tie a sentence to a text answer. */
const COMMON = new Set([
  "a",
  "an",
  "and",
  "at",
  "by",
  "for",
  "from",
  "in",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
]);

/** The span of a turn the oracle quotes for an answer: its supporting sentences, first to last. */
export function supportingSpan(
  source: TimelineSource,
  answer: string,
  asOf: string,
): [number, number] {
  const spans = sentenceSpans(source.text);
  const wanted: MemoryValue[] = answerValues(answer, asOf);
  const valuesIn = (span: [number, number]) => quoteValues(source.text, span, source.recordedAt);
  let chosen: [number, number][];
  if (wanted.length > 0) {
    chosen = spans.filter((span) =>
      valuesIn(span).some((value) => wanted.some((want) => sameValue(want, value))),
    );
    if (chosen.length === 0) {
      const kinds = new Set(wanted.map((want) => want.kind));
      chosen = spans.filter((span) => valuesIn(span).some((value) => kinds.has(value.kind)));
    }
  } else {
    const words = new Set(lexicalTokens(answer).filter((word) => !COMMON.has(word)));
    chosen = spans.filter((span) =>
      lexicalTokens(source.text.slice(span[0], span[1])).some((word) => words.has(word)),
    );
  }
  const first = chosen[0];
  const last = chosen.at(-1);
  return first && last ? [first[0], last[1]] : [0, source.text.length];
}

/** The oracle's call for a question, given the prompt's labelled turns. */
export function oracleAnswer(question: OracleQuestion, turns: readonly PromptTurn[]): ToolAnswer {
  const answer = question.expected.answer;
  const first = question.expected.support[0];
  if (answer === null || !first) return { answer: null, citations: [] };
  const cited = new Set(first);
  const citations = turns
    .filter((turn) => cited.has(turn.source.id))
    .map((turn) => {
      const [start, end] = supportingSpan(turn.source, answer, question.asOf);
      return { turn: turn.label, quote: turn.source.text.slice(start, end) };
    });
  if (citations.length !== cited.size) {
    throw new Error(`${question.id}: a supporting turn isn't in the prompt`);
  }
  return { answer, citations };
}
