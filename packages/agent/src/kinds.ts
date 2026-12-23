// Puts a drafted card right where its own quoted words settle what kind it is (ADR-0067). The
// prompt states the same rules, but a small model doesn't always follow them. Pure, and run before
// the drafts are linked (`understandTurn`).
//
// Reps say several things in one long sentence, so nothing here reads past a card's own quote, and
// a quote that says more than one thing settles nothing. What a quote can't settle is left as the
// model had it: a date or a title it left out stays empty, and Earshot asks when a thing is due.
import type { UtteranceFinalV2 } from "@earshot/core";
import { contentWords } from "@earshot/understanding/faithfulness";
import { locateQuote, spanText } from "./evidence";
import type { ToolField, ToolProposal } from "./schema";

type Draft<T extends ToolProposal["type"]> = Extract<ToolProposal, { type: T }>;
/** The cards that say one thing in free text, and can say the same thing twice between them. */
type TextDraft = Draft<"note" | "task" | "commitment" | "meeting">;
type Utterances = readonly UtteranceFinalV2[];

/** The drafts, with a promise made a commitment and one thing said made one card. */
export function settleKinds(
  drafts: readonly ToolProposal[],
  utterances: Utterances,
): ToolProposal[] {
  return withoutTwins(
    drafts.map((draft) => asPromise(draft, utterances)),
    utterances,
  );
}

/** Words that may open a quote without being part of what it says. */
const OPENING = /^(?:(?:and|but|so|also|then|um|uh|okay|yeah)[ ,]+)+/iu;
/** What joins a second thing to the first, makes it depend on something, or denies it. */
const MORE_THAN_ONE =
  /[;:!?–—]|[,.](?=\s)|\b(?:and|but|or|so|because|since|while|though|although|if|unless|once|when|which|who|whose|where|then|plus|not|never|cannot)\b|n['’]t\b/iu;

/** A quote's words when it says one thing, plainly; null when it isn't in the turn or says more. */
function oneThing(quote: string, utterances: Utterances): string | null {
  const location = locateQuote(quote, utterances);
  if (location === null) return null;
  const said = spanText(location)
    .trim()
    .replace(OPENING, "")
    .replace(/[\s.,!?;]+$/u, "");
  return said === "" || MORE_THAN_ONE.test(said) ? null : said;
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

const wordsOf = (draft: TextDraft) => new Set(contentWords(String(mainField(draft).value)));

// ─── A promise is a commitment ───────────────────────────────────────────────────────────────

const NAME = "\\p{Lu}[\\p{L}\\p{N}'’&.-]*(?: (?:\\p{Lu}|&)[\\p{L}\\p{N}'’&.-]*)*";
/** "at Acme", "over at Acme", "from Acme": beside the person told, not part of the name. */
const PLACE = `(?: (?:over )?(?:at|from) ${NAME})?`;
/** After "we'd", a verb still to be done: "we'd already", "we'd sent", and "we'd need" aren't. */
const TO_DO =
  "(?! (?:already|just|always|probably|maybe|be|been|have|had|need|see|think|know|hope|consider|sent|done|gone|made|got|given|seen|taken|met|lost|won|found|built|put|love|like|want|prefer|rather)\\b)(?! \\p{L}+ed\\b)";
const TOLD = new RegExp(
  `^(?:[Ii]|[Ww]e) (?:told|promised|assured) (${NAME})${PLACE} (?:that )?(?:we|I)(?:['’](?:d|ll)| would| will)(?!\\p{L}|['’])${TO_DO}`,
  "u",
);
const PROMISED = new RegExp(
  `^(?:[Ii]|[Ww]e) promised (${NAME})${PLACE} (?:a|an|the|our|some|updated|revised|new)\\b`,
  "u",
);

/** A note whose quote is a promise to a customer, and says that: "I told Lena we'd hold it". */
function asPromise(draft: ToolProposal, utterances: Utterances): ToolProposal {
  if (draft.type !== "note") return draft;
  const { body } = draft.fields;
  const said = oneThing(body.quote, utterances);
  if (said === null) return draft;
  const name = (TOLD.exec(said) ?? PROMISED.exec(said))?.[1];
  const heard = new Set(contentWords(said));
  if (name === undefined || ![...wordsOf(draft)].every((word) => heard.has(word))) return draft;
  return {
    type: "commitment",
    target: draft.target,
    fields: { text: body, counterpart: { value: name, quote: name }, dueDate: null },
  };
}

// ─── One thing said, one card ────────────────────────────────────────────────────────────────

const PROMISE = /\b(?:(?:I|we) (?:promised|committed)|we owe)\b/iu;
const TO_ME = /\bI (?:owe|need to|have to)\b/iu;
const WANTED = /\b(?:wants?|wanted|asked for|would like|needs?)\b/iu;
const AGREED = /\b(?:agreed|booked|scheduled|confirmed)\b/iu;

/** Which of two kinds a quote says, or null when it doesn't settle that. */
function kindSaid(said: string, kinds: readonly TextDraft["type"][]): TextDraft["type"] | null {
  if (TOLD.test(said) || PROMISE.test(said)) return "commitment";
  if (TO_ME.test(said)) return "task";
  if (!kinds.includes("task") || !kinds.includes("meeting")) return null;
  if (WANTED.test(said) === AGREED.test(said)) return null;
  return WANTED.test(said) ? "task" : "meeting";
}

/** Without a card that says what another card says already, from words the other one quotes. */
function withoutTwins(drafts: readonly ToolProposal[], utterances: Utterances): ToolProposal[] {
  let left = [...drafts];
  for (const kept of drafts) {
    for (const twin of drafts) {
      const at = left.indexOf(kept);
      if (at < 0 || !left.includes(twin)) continue;
      const merged = inPlaceOf(kept, twin, utterances);
      if (merged === null) continue;
      left = left.map((draft, index) => (index === at ? merged : draft));
      left = left.filter((draft) => draft !== twin);
      break;
    }
  }
  return left;
}

/**
 * `kept`, with the date only `twin` had, when it can stand for both; null when it can't. Everything
 * `twin` says has to be in the words `kept` quotes.
 */
function inPlaceOf(
  kept: ToolProposal,
  twin: ToolProposal,
  utterances: Utterances,
): ToolProposal | null {
  if (!isTextDraft(kept) || !isTextDraft(twin) || kept.type === twin.type) return null;
  const said = oneThing(mainField(kept).quote, utterances);
  if (said === null || kindSaid(said, [kept.type, twin.type]) !== kept.type) return null;
  const quoted = (field: ToolField) => isWithin(field.quote, mainField(kept).quote, utterances);
  const [ours, theirs] = [wordsOf(kept), wordsOf(twin)];
  const [short, long] = ours.size < theirs.size ? [ours, theirs] : [theirs, ours];
  if (!quoted(mainField(twin)) || short.size === 0) return null;
  if (![...short].every((word) => long.has(word))) return null;
  if (twin.type === "meeting" && (twin.fields.time !== null || twin.fields.attendees !== null))
    return null;
  const [day, other] = [dateOf(kept), dateOf(twin)];
  if (other === null || other.value === day?.value) return kept;
  return day === null && quoted(other) ? withDate(kept, other) : null;
}

function isWithin(quote: string, outer: string, utterances: Utterances): boolean {
  const [inside, around] = [locateQuote(quote, utterances), locateQuote(outer, utterances)];
  return (
    inside !== null &&
    around !== null &&
    inside.utterance === around.utterance &&
    around.span[0] <= inside.span[0] &&
    inside.span[1] <= around.span[1]
  );
}

function dateOf(draft: TextDraft): ToolField | null {
  if (draft.type === "meeting") return draft.fields.date;
  return draft.type === "note" ? null : draft.fields.dueDate;
}

function withDate(draft: TextDraft, { value, quote }: ToolField): ToolProposal | null {
  const date = { value: String(value), quote };
  switch (draft.type) {
    case "task":
      return { ...draft, fields: { ...draft.fields, dueDate: date } };
    case "commitment":
      return { ...draft, fields: { ...draft.fields, dueDate: date } };
    case "meeting":
      return { ...draft, fields: { ...draft.fields, date } };
    default:
      return null;
  }
}
