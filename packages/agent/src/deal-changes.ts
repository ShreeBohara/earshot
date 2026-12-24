// Holds a deal update to what its words say of the deal (ADR-0077), for every model, before the
// drafts are linked (`understandTurn`):
// - a sum that's one part of a bigger price never becomes the deal's amount: it's a note, or a
//   question when the words leave it open;
// - a stage that no quoted word hints at is left out.
// Pure. In doubt it asks.
import type { UtteranceFinalV2 } from "@earshot/core";
import { findAmounts } from "@earshot/understanding/normalize";
import { partOfPrice } from "@earshot/understanding/part-price";
import { hintsAtStage } from "@earshot/understanding/stages";
import { locateQuote, type QuoteLocation } from "./evidence";
import { MAX_FIELD_CHARS, type ToolProposal } from "./schema";

type DealDraft = Extract<ToolProposal, { type: "deal_update" }>;
type NoteDraft = Extract<ToolProposal, { type: "note" }>;

export interface SettledDeals {
  readonly drafts: readonly ToolProposal[];
  /** The deal updates among them whose amount may be only a part of the price. */
  readonly partAmounts: ReadonlySet<ToolProposal>;
}

/**
 * The drafts, with each deal update held to its words. `dealNames` gives the CRM's names for the
 * deals a draft may be about: a sum for phase two is the whole price of a deal called "Phase 2".
 */
export function settleDeals(
  drafts: readonly ToolProposal[],
  utterances: readonly UtteranceFinalV2[],
  dealNames: (draft: DealDraft) => readonly string[],
): SettledDeals {
  const partAmounts = new Set<ToolProposal>();
  const settled = drafts.flatMap((drafted): readonly ToolProposal[] => {
    if (drafted.type !== "deal_update") return [drafted];
    const draft = withoutUnsaidStage(drafted, utterances);
    const { amount } = draft.fields;
    const quote = amount && locateQuote(amount.quote, utterances);
    if (!amount || !quote) return [draft];

    const { text } = quote.utterance;
    const { part, said } = partOfPrice(text, sumAt(quote, amount.value), {
      dealNames: dealNames(draft),
    });
    if (part === null) return [draft];
    const body = text.slice(...said);
    if (part === "unsure" || body.length > MAX_FIELD_CHARS) {
      partAmounts.add(draft);
      return [draft];
    }
    const { stage, closeDate } = draft.fields;
    const left =
      stage || closeDate ? [{ ...draft, fields: { ...draft.fields, amount: null } }] : [];
    if (drafts.some((other) => notes(other, amount.value))) return left;
    const note: NoteDraft = {
      type: "note",
      target: draft.target,
      fields: { body: { value: body, quote: body } },
    };
    return [...left, note];
  });
  return { drafts: settled, partAmounts };
}

/** Where the sum itself is in the words quoted for it: models often quote the whole sentence. */
function sumAt({ utterance, span }: QuoteLocation, value: string | number): [number, number] {
  const [start, end] = span;
  const sums = findAmounts(utterance.text.slice(start, end));
  const [only, ...others] = sums.filter(({ bare }) => !bare);
  // A value the model got wrong is put right later, from the one sum its words hold.
  const sum =
    sums.find(({ readings }) => readings.some((reading) => reading === Number(value))) ??
    (others.length === 0 ? only : undefined);
  return sum ? [start + sum.start, start + sum.end] : [start, end];
}

/** Whether a draft is a note that already has the sum in it. */
function notes(draft: ToolProposal, value: string | number): boolean {
  return (
    draft.type === "note" &&
    findAmounts(String(draft.fields.body.value)).some(({ readings }) =>
      readings.some((reading) => reading === Number(value)),
    )
  );
}

/**
 * The deal update without a stage that none of its quoted words hints at: "Closed won" from "is a
 * go". A stage with nothing beside it stays, and `checkField` asks about it.
 */
function withoutUnsaidStage(draft: DealDraft, utterances: readonly UtteranceFinalV2[]): DealDraft {
  const { stage, amount, closeDate } = draft.fields;
  if (!stage || (!amount && !closeDate)) return draft;
  if (locateQuote(stage.quote, utterances) === null) return draft;
  if (hintsAtStage(String(stage.value), stage.quote)) return draft;
  return { ...draft, fields: { ...draft.fields, stage: null } };
}
