// Whether a spoken sum is one part of a bigger price (ADR-0077): "the first phase is ninety
// thousand and the rest comes next year". Set as the deal's amount, it would be a wrong price, the
// worst mistake a card can make. Pure, and by the words alone: the model that drafted the amount has
// already missed it.
import { isNegated } from "./normalize/negation";

/**
 * What the words around a sum say of it:
 * - `part`: it's one part of the price, so the deal's amount hasn't changed;
 * - `unsure`: it may be, or the rep set the amount to a part, so somebody has to ask;
 * - null: nothing says it's a part.
 */
export type PartOfPrice = "part" | "unsure" | null;

export interface PartReading {
  readonly part: PartOfPrice;
  /** `[start, end)` in the text of the sentences that say so. */
  readonly said: readonly [number, number];
}

const ORDER = "first|initial|opening|second|third|next|last|final|each|every|one";
/** A part of a price, named. */
const PART = new RegExp(
  [
    `(?:${ORDER})[- ](?:phase|tranche|wave|instal+ment|payment|milestone)s?`,
    "(?:first|initial) (?:stage|step)",
    "phase (?:one|two|three|four|[1-4])",
    // "Their first year with us" is no part of a price.
    "(?:(?:first|second|third)[- ]year|year (?:one|two|three|[1-3]))(?! (?:with|as|of|here)\\b)",
    "(?:first|second) (?:month|(?:two|three|six) months)(?! (?:with|as|of|here)\\b)",
    "deposit",
    "down ?payment",
    "up[- ]?front",
    "retainer",
    "instal+ments?",
  ].join("|"),
  "iu",
);
/** Words that split a price, when said near the sum but not of it. */
const SPLIT =
  /\b(?:phase[sd]?|phasing|instal+ments?|tranches?|deposit|down ?payment|up[- ]?front)\b/giu;
/** What's left to pay: "the rest comes next year", but not "the rest of the team". */
const REST =
  /\b(?:the|and|with) (?:rest|remainder|remaining|balance|other half|second half)\b(?! of (?!it\b|(?:the|their|that|this) (?:money|budget|amount|payment|price|cost|work|sites|rollout|project|deal|contract|order)\b))/iu;
/** A trial inside a deal that isn't one. */
const TRIAL = /\b(?:pilot|trial|proof of concept)\b/iu;
/** Straight after the sum, a rate: "two hundred a seat", "nine hundred per month". */
const RATE =
  /^\s*(?:dollars |bucks )?(?:(?:a|an|per|each|every) (?:month|week|day|quarter|site|location|store|clinic|building|floor|seat|user|person|head|unit|license|device|sensor|machine|truck|vehicle|line)\b|apiece\b|each\b|(?:a|per|each) year (?:for|over) (?:the next )?\S+ years\b)/iu;
/** Straight after the sum: "ninety thousand to start". */
const TO_START =
  /^\s*(?:dollars )?(?:(?:just )?to (?:start|begin)(?: with)?|for now|for starters)\s*$/iu;
/** The sum is the whole price, whatever else is said. */
const WHOLE = /\b(?:total|altogether|all in|all told|overall|in all|entire|combined|whole)\b/iu;
/** The rep changes the deal, rather than says what something costs. */
const SETS =
  /\b(?:set|bump|change|update|raise|lower|increase|cut|drop|drops|goes (?:up|down)|went (?:up|down)|make it|put it|deal|amount|number)\b/iu;
/** A part that's over, which says nothing of the sum: "after the first phase". */
const OVER =
  /\b(?:after|since|following|beyond|past|before|until|once|when) (?:\S+ ){0,3}?(?:phase|pilot|trial|deposit|year|instal+ment|payment)s?(?: (?:one|two|three))?\b/giu;

const JOIN = /[,;:.!?–—]|\s(?=(?:and|but|so|then|because|since|while|though|with)\s)/u;
const SENTENCE = /(?:[^.!?\n]|[.!?](?=[^\s.!?]))+[.!?]*/gu;

/**
 * Reads the sum at `span` in what was said. `trialDeal` says the deal is itself a pilot or a trial,
 * whose price a pilot's price is.
 */
export function partOfPrice(
  text: string,
  span: readonly [number, number],
  { trialDeal = false }: { readonly trialDeal?: boolean } = {},
): PartReading {
  const sentences = [...text.matchAll(SENTENCE)].map((match) => ({
    start: match.index + (match[0].length - match[0].trimStart().length),
    end: match.index + match[0].trimEnd().length,
  }));
  const at = sentences.findIndex(({ start, end }) => start <= span[0] && span[1] <= end);
  const sentence = sentences[at] ?? { start: 0, end: text.length };
  const next = sentences[at + 1];
  const own: [number, number] = [sentence.start, sentence.end];

  const before = text.slice(sentence.start, span[0]).split(JOIN).at(-1) ?? "";
  const after = text.slice(span[1], sentence.end).split(JOIN)[0] ?? "";
  // A gap where the sum was, so words on either side of it never read as one phrase.
  const clause = `${before} … ${after}`.replace(OVER, " ");
  if (WHOLE.test(clause)) return { part: null, said: own };

  const words = text.slice(...own);
  const rest = REST.test(words);
  const named =
    PART.test(clause) ||
    RATE.test(after) ||
    TO_START.test(after) ||
    (!trialDeal && TRIAL.test(clause));
  if (named) return { part: SETS.test(clause) ? "unsure" : "part", said: own };
  if (rest) return { part: "unsure", said: own };
  if (next && REST.test(text.slice(next.start, next.end))) {
    return { part: "unsure", said: [own[0], next.end] };
  }
  const split = [...words.replace(OVER, (over) => " ".repeat(over.length)).matchAll(SPLIT)].some(
    (match) => !isNegated(words, [match.index, match.index + match[0].length]),
  );
  return { part: split && !SETS.test(clause) ? "unsure" : null, said: own };
}
