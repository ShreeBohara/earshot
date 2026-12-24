// No note for words that only end the debrief, or only say that a company isn't the one meant
// (ADR-0076). "That's all from Blue Harbor" makes some models draft a note that says just that, and
// "Quill Dental is a different company" one on the wrong customer. It's dropped here, in code, for
// every model, in the
// browser before the answer goes to the edge, as ./known-contacts.ts does for contacts. In doubt,
// the note stays.
import type { UtteranceFinalV2 } from "@earshot/core";
import { onlyCloses } from "@earshot/understanding/closing";
import { onlySetsApart } from "@earshot/understanding/set-apart";
import { locateQuote, type QuoteLocation } from "./evidence";
import type { ToolProposal } from "./schema";
import type { LinkSession } from "./understand";

type NoteDraft = Extract<ToolProposal, { type: "note" }>;

interface ClosingContext {
  readonly utterances: readonly UtteranceFinalV2[];
  readonly session: Pick<LinkSession, "index">;
}

/**
 * The drafts, less each note whose words only end the debrief, move on from one customer, or set
 * another company apart.
 */
export function withoutClosingNotes(
  drafts: readonly ToolProposal[],
  ctx: ClosingContext,
): readonly ToolProposal[] {
  return drafts.filter((draft) => draft.type !== "note" || !saysNothingElse(draft, ctx));
}

/**
 * The whole sentences are read, not only the quote: "That's it" may be cut from "That's it for the
 * pilot, they're out". The note must say nothing else either, unless there's nothing else in the turn.
 */
function saysNothingElse(
  { fields: { body } }: NoteDraft,
  { utterances, session: { index } }: ClosingContext,
): boolean {
  const quote = locateQuote(body.quote, utterances);
  if (quote === null) return false;
  const empty = [(text: string) => onlyCloses(text, index), onlySetsApart];
  return empty.some(
    (says) =>
      utterances.every(({ text }) => says(text)) ||
      (says(sentencesAround(quote)) && says(String(body.value))),
  );
}

/** The sentences a quote touches, whole. */
function sentencesAround({ utterance: { text }, span }: QuoteLocation): string {
  // A full stop with a small letter after it, as in "Acme Corp. signed", ends no sentence.
  const ends = [...text.matchAll(/[.!?]+(?=\s+\P{Ll}|\s*$)/gu)].map(
    (match) => match.index + match[0].length,
  );
  const start = ends.findLast((end) => end <= span[0]) ?? 0;
  const end = ends.find((at) => at >= span[1]) ?? text.length;
  return text.slice(start, end);
}
