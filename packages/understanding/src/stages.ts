// The deal stages Earshot expects to hear: HubSpot's defaults, which the demo CRM uses too, by the
// labels the inbox shows. A short fixed list, unlike the CRM's records, so the speech engine gets
// it as keyterms and the model gets it in the tool's schema (ADR-0060). A test in the web app holds
// it to the demo CRM's stages. A CRM with stages of its own still works as before: the model
// writes the rep's words, and the sync reads them against that CRM's stages (ADR-0041).
import { foldName, similarity, wordSimilarity } from "./names";

export const DEAL_STAGE_LABELS = [
  "Appointment scheduled",
  "Qualified to buy",
  "Presentation scheduled",
  "Decision maker bought in",
  "Contract sent",
  "Closed won",
  "Closed lost",
] as const;

/**
 * What a card asks when the model named a stage its quote doesn't say ("Closed Won" from "market
 * closed to win"): the model's stage, then the other listed stage most like the quote and that
 * stage together, so "Closed won" is asked beside "Closed lost". Null for a stage that isn't
 * listed, where there's nothing to offer beside it.
 */
export function stageReadings(value: string, quote: string): [string, string] | null {
  const written = foldName(value);
  const said = foldName(quote);
  if (!DEAL_STAGE_LABELS.some((label) => foldName(label) === written)) return null;
  const [next] = DEAL_STAGE_LABELS.filter((label) => foldName(label) !== written)
    .map((label) => {
      const name = foldName(label);
      return { label, score: likeness(name, said) + likeness(name, written) };
    })
    .sort((a, b) => b.score - a.score);
  return next ? [value, next.label] : null;
}

const likeness = (a: string, b: string) => Math.max(similarity(a, b), wordSimilarity(a, b));
