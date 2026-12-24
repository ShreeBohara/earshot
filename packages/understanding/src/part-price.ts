// Whether a spoken sum is one part of a bigger price (ADR-0077): "the first phase is ninety
// thousand and the rest comes next year". Set as the deal's amount, it would be a wrong price, the
// worst mistake a card can make. A right price kept from the deal is the same mistake from the other
// side, so a sum is only surely a part when nothing said beside it speaks for the whole price.
// Pure, and by the words alone: the model that drafted the amount has already missed it.
import { findAmounts } from "./normalize/amounts";
import { isNegated } from "./normalize/negation";

/**
 * What the words around a sum say of it:
 * - `part`: it's one part of the price, so the deal's amount hasn't changed;
 * - `unsure`: it may be, or something also speaks for the whole price, so somebody has to ask;
 * - null: nothing says it's a part.
 */
export type PartOfPrice = "part" | "unsure" | null;

export interface PartReading {
  readonly part: PartOfPrice;
  /** `[start, end)` in the text of the sentences that say so. */
  readonly said: readonly [number, number];
}

const NUMBER: Readonly<Record<string, string>> = {
  first: "1",
  initial: "1",
  one: "1",
  second: "2",
  two: "2",
  third: "3",
  three: "3",
  fourth: "4",
  four: "4",
};
const UNIT = "phase|stage|step|part|tranche|wave|instal+ment|payment|milestone|half|year|month";
/**
 * A part of a price, named: "phase two", "the second year", "the last payment". Not "their first year
 * with us", "in the first half", or a deal's "next stage".
 */
const PART = new RegExp(
  [
    `(?<!\\b(?:in|by|during) (?:the )?(?=\\S+ half))\\b(first|initial|second|third|fourth)[- ](${UNIT})s?\\b(?! (?:with|as|here)\\b| of (?:the |this |next )?(?:year|month|quarter|\\d))`,
    `\\b(phase|stage|step|part|tranche|wave|milestone|year) (one|two|three|four|[1-4])\\b`,
    `\\b(?:opening|next|last|final|each|every)[- ](?:phase|tranche|wave|instal+ment|payment|milestone)s?\\b`,
    `\\b(?:first|initial) (?:two|three|six) months\\b`,
    `\\b(?:deposit|down ?payment|retainer|instal+ments)\\b`,
  ].join("|"),
  "giu",
);
/** All of the price is paid early: "up front" then says when, not how much. */
const PAID_WHOLE =
  /\b(?:full|in full|all of it|it all|prepa(?:y|ys|ying|id|yment)|whole|entire|everything)\b/iu;
/** What's left to pay: "the rest comes next year", but not "the rest of the team". */
const REST =
  /(?<!\b(?:in|by|during) )\b(?:the|and|with) (?:rest|remainder|remaining|balance|other half|second half)\b(?! of (?!it\b|(?:the|their|that|this) (?:money|budget|amount|payment|price|cost|work|sites|rollout|project|deal|contract|order)\b))/iu;
/** A trial inside a deal that isn't one. */
const TRIAL = /\b(?:pilot|trial|proof of concept)\b/iu;
/** Leaving a trial for the real thing, whose price the sum then is: "convert the trial to a paid plan". */
const LEAVES_TRIAL =
  /\b(?:pilot|trial|proof of concept) (?:\S+ ){0,2}?(?:to|into) (?:\S+ ){0,3}?(?:paid|full|production|annual|yearly|monthly|permanent|contract|agreement|subscription|licen[cs]e|plan|roll-?out|deployment|deal|customers?)\b/iu;
/** Straight after the sum, a rate: "two hundred a seat", "nine hundred for each clinic". */
const RATE =
  /^\s*(?:dollars |bucks )?(?:(?:a|an|per|each|every) (?:month|week|day|quarter|site|location|store|clinic|building|floor|seat|user|person|head|unit|license|device|sensor|machine|truck|vehicle|line)\b|(?:for|at) (?:each|every)\b|(?:monthly|weekly|daily|quarterly)\b|on a (?:monthly|weekly|daily|quarterly|per[- ]\S+) basis\b|apiece\b|each\b|(?:a|per|each) year (?:for|over) (?:the next )?\S+ years\b)/iu;
/** Straight after the sum: "ninety thousand to start". */
const TO_START =
  /^\s*(?:dollars )?(?:(?:just )?to (?:start|begin)(?: with)?|for now|for starters)\s*$/iu;
/** After the sum, a share of a bigger one: "forty thousand of it", "out of the ninety". */
const SHARE =
  /^\s*(?:dollars )?(?:(?:out )?of (?:it|that|this|the|a|an|their|our)|for (?:just |only )?(?:part|half|some) of)\b|\bso far\b/iu;
/** Before the sum, more on top of a price, or only the start of one: "another forty thousand". */
const NOT_ALL =
  /\b(?:another|additional|extra)\s*(?:\$\s*)?$|\bstart(?:s|ing)? (?:small\b|(?:off )?with\s*(?:\$\s*)?$)/iu;
const PAID_AT =
  "(?:on|at|upon) (?:signing|signature|kick-?off|delivery|completion|acceptance|go-?live|launch|install(?:ation)?)";
/** Straight after the sum, one of several payments: "forty thousand on delivery". */
const PAID_ON = new RegExp(`^\\s*(?:dollars )?${PAID_AT}\\b`, "iu");
/** Words that split a price, or say when it's paid, near the sum but not of it. */
const SPLIT = new RegExp(
  `\\b(?:phase[sd]?|phasing|(?<!\\bin (?:\\S+ )?)instal+ments?|tranches?|deposit|down ?payment|up[- ]?front|half (?:now|today|down|up ?front|before|when|then|later|${PAID_AT}|of (?:it|that|the (?:money|budget|price|total|amount|work|rollout|project))))\\b`,
  "giu",
);
const PAID_NOW = /^\s*(?:dollars )?(?:now|today|this (?:month|quarter|year))\b/iu;
const PAID_LATER = new RegExp(
  `\\b(?:later|then|after that|next (?:month|quarter|year|spring|summer|fall|winter)|${PAID_AT})\\b`,
  "iu",
);
/** The sum is the whole price, whatever else is said. */
const WHOLE =
  /\b(?:total|altogether|all in|all told|overall|in all|entire|combined|whole|(?:in|one) (?:single )?(?:full|payment)|full (?:amount|price|cost|value|contract|deal))\b/iu;
/** Speaks for the whole price beside a part, so the part has to be asked about. */
const SPEAKS_FOR_WHOLE =
  /\b(?:full|paid (?:plan|version|tier|contract|subscription|account)|annual|yearly|contract|agreement|subscription|production|permanent|renew(?:al|als|ed|ing|s)?)\b/iu;
/** The trial grows into something, which the sum may be the price of: "expand the pilot to six sites". */
const GROWS =
  /\b(?:turn|extend|expand|convert|roll|mov|grow|upgrad|scal|becom|became|go|went|graduat|transition)(?:e|es|s|ed|ing|n)?\b/iu;
/** When, and perhaps what for: "in the first phase they'll pay forty thousand". */
const DURING = /\b(?:in|by|during) (?:the |their )?(?:first|initial|second|third|fourth)[- ]/iu;
/** The rep changes the deal, rather than says what something costs. */
const SETS =
  /\b(?:set|bump|change|update|raise|lower|increase|cut|drop|drops|goes (?:up|down)|went (?:up|down)|make it|put it|deal|amount|number)\b/iu;
/** A part that's over, which says nothing of the sum: "after the first phase". */
const OVER =
  /\b(?:after|since|following|beyond|past|before|until|once|when) (?:\S+ ){0,3}?(?:phase|pilot|trial|deposit|year|instal+ment|payment)s?(?: (?:one|two|three))?\b/giu;
/** What's still to come: "a pilot at eight thousand before the full rollout". */
const TO_COME = /\b(?:before|ahead of|until) .*$/iu;

const JOIN = /[,;:.!?–—]|\s(?=(?:and|but|so(?! far)|then|because|since|while|though|with)\s)/u;
const SENTENCE = /(?:[^.!?\n]|[.!?](?=[^\s.!?]))+[.!?]*/gu;

/** A named part as one key, however it's said: "phase two", "Phase 2" and "the second phase". */
function partKey([said, before, unit, unitFirst, after]: RegExpMatchArray): string {
  const number = (before ?? after)?.toLowerCase();
  const name = (unit ?? unitFirst)?.toLowerCase();
  if (number === undefined || name === undefined) return said.toLowerCase();
  return `${name} ${NUMBER[number] ?? number}`;
}

const blank = (text: string) => " ".repeat(text.length);

/**
 * Reads the sum at `span` in what was said. `dealNames` are the CRM's names for the deals it may be
 * about: the price of a pilot, or of phase two, is the whole price of a deal called that.
 */
export function partOfPrice(
  text: string,
  span: readonly [number, number],
  { dealNames = [] }: { readonly dealNames?: readonly string[] } = {},
): PartReading {
  const sentences = [...text.matchAll(SENTENCE)].map((match) => ({
    start: match.index + (match[0].length - match[0].trimStart().length),
    end: match.index + match[0].trimEnd().length,
  }));
  const at = sentences.findIndex(({ start, end }) => start <= span[0] && span[1] <= end);
  const sentence = sentences[at] ?? { start: 0, end: text.length };
  const next = sentences[at + 1];
  const own: [number, number] = [sentence.start, sentence.end];

  // Words that name the deal itself, or a part that's over, say nothing of the sum. Blanks keep every
  // other word where it was.
  const named = new Set(dealNames.flatMap((name) => [...name.matchAll(PART)].map(partKey)));
  const trialDeal = dealNames.some((name) => TRIAL.test(name));
  const words = text
    .slice(...own)
    .replace(PART, (...match) =>
      named.has(partKey(match as unknown as RegExpMatchArray)) ? blank(match[0]) : match[0],
    )
    .replace(OVER, blank);
  const [start, end] = [span[0] - own[0], span[1] - own[0]];
  const before = words.slice(0, start).split(JOIN).at(-1) ?? "";
  const after = words.slice(end).split(JOIN)[0] ?? "";
  // A gap where the sum was, so words on either side of it never read as one phrase.
  const clause = `${before} … ${after}`;
  const has = (pattern: RegExp, where: string) => where.search(pattern) >= 0;

  const rate = RATE.test(after);
  const part =
    has(PART, clause) ||
    TO_START.test(after) ||
    (!trialDeal && TRIAL.test(clause) && !LEAVES_TRIAL.test(clause));
  if (rate || part) {
    const open =
      SPEAKS_FOR_WHOLE.test(words.replace(TO_COME, "")) ||
      DURING.test(clause) ||
      (TRIAL.test(clause) && GROWS.test(clause));
    const unsure = (part && open) || SETS.test(clause) || WHOLE.test(words);
    return { part: unsure ? "unsure" : "part", said: own };
  }
  if (SHARE.test(after) || NOT_ALL.test(words.slice(0, start)))
    return { part: "unsure", said: own };
  if (WHOLE.test(clause)) return { part: null, said: own };
  if (REST.test(words)) return { part: "unsure", said: own };
  if (next && REST.test(text.slice(next.start, next.end))) {
    return { part: "unsure", said: [own[0], next.end] };
  }
  if (SETS.test(clause)) return { part: null, said: own };
  const several = findAmounts(words).filter(({ bare }) => !bare).length > 1;
  if (PAID_ON.test(after) || (several && PAID_NOW.test(after) && PAID_LATER.test(words))) {
    return { part: "unsure", said: own };
  }
  const split = [...words.matchAll(SPLIT)].some(
    ({ 0: said, index }) =>
      !isNegated(words, [index, index + said.length]) &&
      !(/^up/iu.test(said) && PAID_WHOLE.test(words)),
  );
  return { part: split ? "unsure" : null, said: own };
}
