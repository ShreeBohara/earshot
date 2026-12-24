// A pilot's price and length are never lost (ADR-0078). "The pilot covers six sites for sixty days at
// eight thousand dollars" fits no field of a deal, so some models answer it with no card at all. With
// nothing else made of the turn, the sentence itself becomes a note. Pure.
import type { UtteranceFinalV2 } from "@earshot/core";
import type { LinkIndex } from "@earshot/understanding/link";
import { findAmounts, isNegated } from "@earshot/understanding/normalize";
import { type QuoteLocation, spanText } from "./evidence";
import { companiesSaid, namesSaid, within } from "./names-said";
import { MAX_FIELD_CHARS, type ToolProposal } from "./schema";

const PILOT = /\b(?:pilot|trial|proof of concept)\b/iu;
const LENGTH =
  /\b(?:\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|thirty|sixty|ninety)[- ](?:day|week|month|year)s?\b/iu;
/** Old news, a maybe, or something the rep has yet to send. */
const NOT_SETTLED =
  /\b(?:still|unchanged|same|already|last (?:month|quarter|year)|if|maybe|might|whether|send|quote|used to|was)\b/iu;
const SENTENCE = /(?:[^.!?\n]|[.!?](?=[^\s.!?]))+[.!?]*/gu;

/** A note with the sentence that gives a pilot its price and its length, or null. */
export function pilotNote(
  utterances: readonly UtteranceFinalV2[],
  index: LinkIndex,
): ToolProposal | null {
  for (const utterance of utterances) {
    for (const match of utterance.text.matchAll(SENTENCE)) {
      const sentence = match[0].trim();
      if (!saysTerms(sentence) || sentence.length > MAX_FIELD_CHARS) continue;
      const start = match.index + match[0].indexOf(sentence);
      const said: QuoteLocation = {
        utterance,
        span: [start, start + sentence.length],
        match: "exact",
      };
      const [company, ...others] = companiesSaid(
        namesSaid([utterance], index).filter((name) => within(name, said)),
      );
      return {
        type: "note",
        target:
          company && others.length === 0
            ? { quote: company.text, kind: "company", company: null }
            : null,
        fields: { body: { value: sentence, quote: spanText(said) } },
      };
    }
  }
  return null;
}

function saysTerms(sentence: string): boolean {
  if (sentence.endsWith("?") || NOT_SETTLED.test(sentence)) return false;
  if (!PILOT.test(sentence) || !LENGTH.test(sentence)) return false;
  return findAmounts(sentence).some(
    ({ bare, currency, text, start, end }) =>
      !bare &&
      (currency !== null || /thousand|hundred|million|grand|\dk\b/iu.test(text)) &&
      !isNegated(sentence, [start, end]),
  );
}
