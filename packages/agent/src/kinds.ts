// Puts a drafted card right where the turn's own words settle it (ADR-0067). The prompt states the
// same rules, but a small model doesn't always follow them: the first eight scripts on real
// providers had a promise and a price in notes, a debt as two cards, and a title and a due date
// left out. Pure, and run before the drafts are linked (`understandTurn`).
//
// Each rule reads one sentence and only narrow wordings of it, and does nothing when unsure. It
// only ever uses words the rep said, so there's nothing here for the model to have invented.
import type { UtteranceFinalV2 } from "@earshot/core";
import { contentWords } from "@earshot/understanding/faithfulness";
import {
  callDate,
  findAmounts,
  findCorrection,
  findDates,
  isNegated,
  type TextToken,
  tokenize,
  type ValueFinder,
} from "@earshot/understanding/normalize";
import { sentencesOf } from "@earshot/understanding/stages";
import { locateQuote, type QuoteLocation } from "./evidence";
import type { ToolField, ToolProposal } from "./schema";

export interface SaidInTurn {
  readonly utterances: readonly UtteranceFinalV2[];
  readonly callTime: string;
  readonly timeZone: string;
}

type Draft<T extends ToolProposal["type"]> = Extract<ToolProposal, { type: T }>;
/** The cards that say one thing in free text, and can say the same thing twice between them. */
type TextDraft = Draft<"note" | "task" | "commitment" | "meeting">;

/** The drafts, with each of the rules below applied. */
export function settleKinds(drafts: readonly ToolProposal[], said: SaidInTurn): ToolProposal[] {
  const settled = drafts.map((draft) => asPromise(draft, said));
  return withoutTwins(settled, said)
    .map((draft) => withTitle(draft, said))
    .map((draft) => withDueDate(draft, said));
}

// ─── Sentences ───────────────────────────────────────────────────────────────────────────────

interface Sentence {
  readonly text: string;
  readonly utterance: UtteranceFinalV2;
  /** Where it starts in its utterance. */
  readonly start: number;
}

/** The one sentence that holds a quote, or null when the quote isn't in the turn or spans two. */
function sentenceOf(quote: string, said: SaidInTurn): Sentence | null {
  const location = locateQuote(quote, said.utterances);
  return location === null ? null : sentenceAround(location);
}

function sentenceAround({ utterance, span }: QuoteLocation): Sentence | null {
  const found = sentencesOf(utterance.text).find(
    ({ start, end }) => start <= span[0] && span[1] <= end,
  );
  return found ? { text: found.text, utterance, start: found.start } : null;
}

/** Whether the rep takes a value back, in its sentence or the next: "Monday. Scratch that, Tuesday." */
function takenBack(
  { start, end }: { readonly start: number; readonly end: number },
  sentence: Pick<Sentence, "utterance" | "start">,
  find: ValueFinder,
): boolean {
  const span = [sentence.start + start, sentence.start + end] as const;
  return findCorrection(sentence.utterance.text, span, find) !== null;
}

/** The field that says what a card is about. */
function mainField(draft: TextDraft): ToolField {
  switch (draft.type) {
    case "note":
      return draft.fields.body;
    case "commitment":
      return draft.fields.text;
    default:
      return draft.fields.title;
  }
}

function isTextDraft(draft: ToolProposal): draft is TextDraft {
  return draft.type !== "contact" && draft.type !== "deal_update";
}

// ─── A promise is a commitment ───────────────────────────────────────────────────────────────

const NAME = "\\p{Lu}[\\p{L}\\p{N}'’&.-]*(?: (?:\\p{Lu}|&)[\\p{L}\\p{N}'’&.-]*)*";
/** "at Acme", "over at Acme", "from Acme": beside the person told, not part of the name. */
const PLACE = `(?:,? (?:over )?(?:at|from) ${NAME})?`;
/** After "we'd", a verb still to be done: "we'd already", "we'd sent", and "we'd need" aren't. */
const TO_DO =
  "(?! (?:not|never|already|just|always|been|had|sent|done|gone|made|got|given|seen|taken|met|lost|won|found|built|put|love|like|want|prefer|rather)\\b)(?! \\p{L}+ed\\b)";
const TOLD = new RegExp(
  `\\b(?:[Ii]|[Ww]e) (?:told|promised|assured) (${NAME})${PLACE},? (?:that )?(?:we|I)(?:['’](?:d|ll)| would| will)(?!\\p{L}|['’])${TO_DO}`,
  "u",
);
const PROMISED = new RegExp(
  `\\b(?:[Ii]|[Ww]e) promised (${NAME})${PLACE} (?:a|an|the|our|some|updated|revised|new)\\b`,
  "u",
);

/** A note of what the rep told a customer they would do: "I told Lena we'd extend the trial". */
function asPromise(draft: ToolProposal, said: SaidInTurn): ToolProposal {
  if (draft.type !== "note") return draft;
  const { body } = draft.fields;
  const sentence = sentenceOf(body.quote, said);
  if (sentence === null) return draft;
  const name = (TOLD.exec(sentence.text) ?? PROMISED.exec(sentence.text))?.[1];
  if (name === undefined) return draft;
  return {
    type: "commitment",
    target: draft.target,
    fields: { text: body, counterpart: { value: name, quote: name }, dueDate: null },
  };
}

// ─── One thing said, one card ────────────────────────────────────────────────────────────────

/** Two cards say the same thing when this share of the shorter one's content words is in both. */
const SAME_THING = 0.75;
const PROMISE = /\b(?:promised?|committed|told|assured|we owe)\b/iu;
const WANTED = /\b(?:wants?|wanted|asked for|would like|['’]d like|needs?)\b/iu;

/** Without a card that says what another card from the same sentence says already. */
function withoutTwins(drafts: readonly ToolProposal[], said: SaidInTurn): ToolProposal[] {
  const dropped = new Set<ToolProposal>();
  const gained = new Map<ToolProposal, ToolField>();
  drafts.forEach((one, at) => {
    for (const other of drafts.slice(at + 1)) {
      if (dropped.has(one)) return;
      if (dropped.has(other) || !isTextDraft(one) || !isTextDraft(other)) continue;
      const sentence = one.type === other.type ? null : sharedSentence(one, other, said);
      if (sentence === null || !sameThing(one, other)) continue;
      const kept = keptKind(one.type, other.type, sentence.text) === one.type ? one : other;
      const twin = kept === one ? other : one;
      dropped.add(twin);
      const due = dueOf(twin);
      if (due !== null) gained.set(kept, due);
    }
  });
  return drafts
    .filter((draft) => !dropped.has(draft))
    .map((draft) => {
      const due = gained.get(draft);
      return due === undefined ? draft : dueOn(draft, due);
    });
}

function sharedSentence(one: TextDraft, other: TextDraft, said: SaidInTurn): Sentence | null {
  const first = sentenceOf(mainField(one).quote, said);
  const second = sentenceOf(mainField(other).quote, said);
  const same =
    first !== null &&
    second !== null &&
    first.utterance === second.utterance &&
    first.start === second.start;
  return same ? first : null;
}

function sameThing(one: TextDraft, other: TextDraft): boolean {
  const [left, right] = [one, other].map(
    (draft) => new Set(contentWords(String(mainField(draft).value))),
  ) as [Set<string>, Set<string>];
  const least = Math.min(left.size, right.size);
  return least > 0 && [...left].filter((word) => right.has(word)).length / least >= SAME_THING;
}

/** Which of two kinds a sentence is, when the model made a card of each. */
function keptKind(
  one: TextDraft["type"],
  other: TextDraft["type"],
  sentence: string,
): TextDraft["type"] {
  const either = [one, other];
  if (either.includes("commitment") && PROMISE.test(sentence)) return "commitment";
  if (either.includes("meeting") && !WANTED.test(sentence)) return "meeting";
  if (either.includes("task")) return "task";
  return one === "note" ? other : one;
}

function dueOf(draft: ToolProposal): ToolField | null {
  if (draft.type === "meeting") return draft.fields.date;
  return draft.type === "task" || draft.type === "commitment" ? draft.fields.dueDate : null;
}

/** The card with that date, if it takes one and has none. */
function dueOn(draft: ToolProposal, due: ToolField): ToolProposal {
  const dueDate = { value: String(due.value), quote: due.quote };
  if (draft.type === "task" && draft.fields.dueDate === null)
    return { ...draft, fields: { ...draft.fields, dueDate } };
  if (draft.type === "commitment" && draft.fields.dueDate === null)
    return { ...draft, fields: { ...draft.fields, dueDate } };
  if (draft.type === "meeting" && draft.fields.date === null)
    return { ...draft, fields: { ...draft.fields, date: dueDate } };
  return draft;
}

// ─── What the model left out ─────────────────────────────────────────────────────────────────

/** A word that makes a phrase a job title, so "our sponsor" and "our main contact" aren't. */
const ROLE =
  /\b(?:manager|director|head|lead|chief|officer|president|vp|c[a-z]o|controller|buyer|engineer|coordinator|administrator|supervisor|analyst|founder|partner|counsel|treasurer|accountant)\b/iu;
/** A title can't end on these: "the new controller on, um, at Acme". */
const LOOSE_END = / (?:on|at|in|of|for|to|and|with|now)$/iu;
const TITLE = "(\\p{L}[\\p{L}/&-]*(?: (?:of |and )?\\p{L}[\\p{L}/&-]*){0,4}?)";

/** A job title said right beside the person's name: "their new head buyer is Lena Ortiz". */
function withTitle(draft: ToolProposal, said: SaidInTurn): ToolProposal {
  if (draft.type !== "contact" || draft.fields.title !== null) return draft;
  const { quote } = draft.fields.name;
  const sentence = sentenceOf(quote, said);
  if (sentence === null || !/^[\p{L}\p{N} .'’-]+$/u.test(quote)) return draft;
  const name = quote.replaceAll(".", "\\.");
  const patterns = [
    `\\b(?:[Tt]he|[Tt]heir|[Oo]ur) (?:new )?${TITLE}(?: (?:over )?(?:at|for) ${NAME})? is (?:now )?${name}(?!\\p{L})`,
    `(?<!\\p{L})${name},? (?:is |is now |)(?:the|their|our) (?:new )?${TITLE}(?= (?:over )?(?:at|for) |[,.;]|$)`,
  ];
  for (const pattern of patterns) {
    const title = new RegExp(pattern, "u").exec(sentence.text)?.[1];
    if (title !== undefined && ROLE.test(title) && !LOOSE_END.test(title))
      return {
        ...draft,
        fields: { ...draft.fields, title: { value: title, quote: title } },
      };
  }
  return draft;
}

/** Before a date, words that make it something other than when the thing is due. */
const NOT_DUE: ReadonlySet<string> = new Set(
  "through until till since from for of about after last".split(" "),
);
/** Words that start a thought of its own, whose date isn't the card's. */
const ASIDE: ReadonlySet<string> = new Set(
  "before after ahead when because that which who if once unless while".split(" "),
);

/**
 * The day a task or a promise is due, when its sentence ends on the only date it names: "call
 * Lena about the outage tomorrow".
 */
function withDueDate(draft: ToolProposal, said: SaidInTurn): ToolProposal {
  if ((draft.type !== "task" && draft.type !== "commitment") || draft.fields.dueDate !== null)
    return draft;
  const sentence = sentenceOf(mainField(draft).quote, said);
  if (sentence === null) return draft;
  const { text } = sentence;
  const [date, ...others] = findDates(text, said.callTime, said.timeZone);
  if (date === undefined || others.length > 0) return draft;
  const [day, ...readings] = date.readings;
  if (!date.certain || day === undefined || readings.length > 0) return draft;
  if (day < callDate(said.callTime, said.timeZone) || takenBack(date, sentence, datesIn(said)))
    return draft;
  if (!/^[\s.!?;,]*$/u.test(text.slice(date.end)) || isNegated(text, [date.start, date.end]))
    return draft;
  const before = tokenize(text.slice(0, date.start));
  const first = tokenize(date.text)[0];
  if (notDue(before.at(-1)) || notDue(first) || before.some(({ key }) => ASIDE.has(key)))
    return draft;
  return dueOn(draft, { value: day, quote: date.text });
}

const datesIn =
  ({ callTime, timeZone }: SaidInTurn): ValueFinder =>
  (text) =>
    findDates(text, callTime, timeZone);
const amountsIn: ValueFinder = (text) => findAmounts(text).filter(({ bare }) => !bare);

const notDue = (token: TextToken | undefined) => token !== undefined && NOT_DUE.has(token.key);

// ─── A deal's amount and close date ──────────────────────────────────────────────────────────

/** An amount or a close date the rep said a deal has, and the sentence that says it. */
export interface SpokenDealValue {
  readonly field: "amount" | "closeDate";
  readonly value: string | number;
  readonly quote: string;
  readonly sentence: string;
}

/** Settled on, right before "at", "for", "on", or "to" and the amount. A budget isn't a deal. */
const SETTLED =
  /\b(?:approved|agreed|signed|accepted|settled)\b(?![^,;]*\bbudget\b)[^,;]* (?:at|for|on|to) (?:about |around )?$/iu;
/** Before it, what makes the amount a wish or a condition. */
const NOT_SETTLED =
  /\b(?:if|once|unless|until|when|wants?|asked|needs?|could|might|may|should|would|will|haven['’]t|hasn['’]t|not|never|almost|nearly)\b|['’](?:d|ll)\b/iu;
const CLOSE_DATE = /\b(?:close|closing) date\b/iu;

/** The amount and close date a turn says a deal has, each where one sentence says a single one. */
export function spokenDealValues(said: SaidInTurn): SpokenDealValue[] {
  return said.utterances.flatMap((utterance) =>
    sentencesOf(utterance.text).flatMap(({ text, start }) => {
      const values: SpokenDealValue[] = [];
      const sentence = text.trim();
      const [amount, ...amounts] = findAmounts(text).filter(({ bare }) => !bare);
      if (amount && amounts.length === 0 && !amount.ambiguous) {
        const before = text.slice(0, amount.start).replace(/\$$/u, "");
        if (
          SETTLED.test(before) &&
          !NOT_SETTLED.test(before) &&
          !takenBack(amount, { utterance, start }, amountsIn)
        )
          values.push({ field: "amount", value: amount.value, quote: amount.text, sentence });
      }
      const [date, ...dates] = findDates(text, said.callTime, said.timeZone);
      const [day, ...days] = date?.readings ?? [];
      if (date?.certain && day !== undefined && dates.length === 0 && days.length === 0) {
        const before = text.slice(0, date.start);
        if (
          CLOSE_DATE.test(before) &&
          !NOT_SETTLED.test(before) &&
          !takenBack(date, { utterance, start }, datesIn(said))
        )
          values.push({ field: "closeDate", value: day, quote: date.text, sentence });
      }
      return values;
    }),
  );
}
