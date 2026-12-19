// The memory reader's checks in code (Phase 7 WP1; ADR 0057). The model reads; this decides what
// of its answer stands. Pure: no I/O, no clock, no AI SDK, so the web app and the evals use it as
// it is (`@earshot/agent/memory/checks`).
//
// 1. A citation must name a turn the prompt showed (its label maps back to a source ID here) and
//    quote words found in that turn: case and spacing ignored, curly and straight quotes and
//    dashes the same (`locateInText`). Each turn counts once. Anything else is dropped.
// 2. A non-null answer with no citation left is an abstention.
// 3. A date or currency amount in the answer must be in a located quote (`./values.ts`). If it
//    isn't, the located quotes together must hold two or more values of its kind (amounts in no
//    other currency), and the answer is marked derived: a sum, a difference, a date and a span.
//    Otherwise the answer is an abstention.
//
// What survives is the checked answer: its words, its citations as `{ sourceId, quote, span }`
// with the turn's own words, whether it's derived, and answered or abstained. The trace says what
// happened to each citation and each value, for the evals.
import type { TimelineSource } from "@earshot/understanding/timeline";
import { locateInText, type QuoteMatch } from "../evidence";
import {
  answerValues,
  comparable,
  type MemoryValue,
  type MemoryValueKind,
  quoteValues,
  sameValue,
  valueKey,
} from "./values";

/** A citation that stands: the turn, the words it quotes (the turn's own), and where. */
export interface CheckedCitation {
  readonly sourceId: string;
  readonly quote: string;
  /** `[start, end)` in UTF-16 code units of the turn's text. */
  readonly span: readonly [number, number];
}

export interface CheckedAnswer {
  readonly status: "answered" | "abstained";
  /** The answer's words, trimmed, spaces collapsed; null when abstained. */
  readonly answer: string | null;
  /** Empty when abstained. */
  readonly citations: readonly CheckedCitation[];
  /** The answer's date or amount isn't in a quote, but computed from two or more that are. */
  readonly derived: boolean;
}

/**
 * What happened to a citation:
 * - `located`: its turn was in the prompt and its quote is in that turn;
 * - `unknown_turn`: its label wasn't in the prompt;
 * - `quote_not_found`: its quote isn't in its turn;
 * - `repeated_turn`: its turn is cited already (each turn counts once).
 */
export type CitationFate = "located" | "unknown_turn" | "quote_not_found" | "repeated_turn";

export interface CitationTrace {
  /** The label as the model wrote it. */
  readonly turn: string;
  readonly fate: CitationFate;
  /** The turn's source ID, when the label was in the prompt. */
  readonly sourceId: string | null;
  /** How the quote was found, when it was. */
  readonly match: QuoteMatch | null;
}

/**
 * How the answer came out:
 * - `answered`: kept, every value in a quote (or none to check);
 * - `derived`: kept, a value computed from two or more in the quotes;
 * - `model_abstained`: the model answered null;
 * - `no_citation`: an answer with no located citation, so an abstention;
 * - `value_unsupported`: a value in no quote and not computable from them, so an abstention;
 * - `no_turns`: the account had no turns by the question's instant, so nothing was asked.
 */
export type AnswerOutcome =
  | "answered"
  | "derived"
  | "model_abstained"
  | "no_citation"
  | "value_unsupported"
  | "no_turns";

export interface ValueTrace {
  readonly kind: MemoryValueKind;
  /** The answer's words for the value. */
  readonly text: string;
  readonly fate: "found" | "derived" | "unsupported";
}

export interface AnswerTrace {
  readonly outcome: AnswerOutcome;
  readonly citations: readonly CitationTrace[];
  readonly values: readonly ValueTrace[];
}

export interface AnswerCheck {
  readonly answer: CheckedAnswer;
  readonly trace: AnswerTrace;
}

/** The model's output, as `submit_answer` takes it. */
export interface MemoryOutput {
  readonly answer: string | null;
  readonly citations: readonly { readonly turn: string; readonly quote: string }[];
}

/** A turn as the prompt labelled it. */
export interface LabelledTurn {
  readonly label: string;
  readonly source: Pick<TimelineSource, "id" | "recordedAt" | "text">;
}

export interface CheckAnswerInput {
  readonly output: MemoryOutput;
  /** The prompt's turns and their labels. */
  readonly turns: readonly LabelledTurn[];
  /** The question's instant, which an answer's yearless date is read against. */
  readonly asOf: string;
}

export const ABSTAINED: CheckedAnswer = Object.freeze({
  status: "abstained",
  answer: null,
  citations: Object.freeze([]) as readonly CheckedCitation[],
  derived: false,
});

/** A label's lookup key, so "t3" and " T3 " find T3. */
function labelKey(turn: string): string {
  return turn.trim().toUpperCase();
}

/** Applies the checks to the model's output. */
export function checkAnswer(input: CheckAnswerInput): AnswerCheck {
  const byLabel = new Map(input.turns.map((turn) => [labelKey(turn.label), turn.source]));
  const kept: CheckedCitation[] = [];
  const located: { readonly source: LabelledTurn["source"]; readonly span: [number, number] }[] =
    [];
  const citations: CitationTrace[] = input.output.citations.map((citation) => {
    const source = byLabel.get(labelKey(citation.turn));
    if (!source) {
      return { turn: citation.turn, fate: "unknown_turn", sourceId: null, match: null };
    }
    if (kept.some((item) => item.sourceId === source.id)) {
      return { turn: citation.turn, fate: "repeated_turn", sourceId: source.id, match: null };
    }
    const found = locateInText(citation.quote, source.text);
    if (!found) {
      return { turn: citation.turn, fate: "quote_not_found", sourceId: source.id, match: null };
    }
    const span: [number, number] = [found.span[0], found.span[1]];
    kept.push({ sourceId: source.id, quote: source.text.slice(span[0], span[1]), span });
    located.push({ source, span });
    return { turn: citation.turn, fate: "located", sourceId: source.id, match: found.match };
  });
  const abstain = (outcome: AnswerOutcome, values: readonly ValueTrace[] = []): AnswerCheck => ({
    answer: ABSTAINED,
    trace: { outcome, citations, values },
  });

  if (input.output.answer === null) return abstain("model_abstained");
  const answer = input.output.answer.trim().replace(/\s+/gu, " ");
  if (answer === "") return abstain("model_abstained");
  if (kept.length === 0) return abstain("no_citation");

  const wanted = answerValues(answer, input.asOf);
  const quoted: MemoryValue[] = located.flatMap(({ source, span }) =>
    quoteValues(source.text, span, source.recordedAt),
  );
  const values: ValueTrace[] = wanted.map((value) => {
    if (quoted.some((quote) => sameValue(value, quote))) {
      return { kind: value.kind, text: value.text, fate: "found" };
    }
    const distinct = new Set(
      quoted.filter((quote) => comparable(value, quote)).map((quote) => valueKey(quote)),
    );
    return {
      kind: value.kind,
      text: value.text,
      fate: distinct.size >= 2 ? "derived" : "unsupported",
    };
  });
  if (values.some((value) => value.fate === "unsupported")) {
    return abstain("value_unsupported", values);
  }
  const derived = values.some((value) => value.fate === "derived");
  return {
    answer: { status: "answered", answer, citations: kept, derived },
    trace: { outcome: derived ? "derived" : "answered", citations, values },
  };
}

export { locateInText, type QuoteMatch, type TextQuoteLocation } from "../evidence";
export {
  type AmountValue,
  answerValues,
  comparable,
  type DateValue,
  type MemoryValue,
  type MemoryValueKind,
  quoteValues,
  sameValue,
  valueKey,
} from "./values";
