// The words that end a debrief, or one customer's part of it: "That's everything", "That's all from
// Blue Harbor", "Moving on to Tidewater". One list for the two that read it: hands-free asks "All
// done?" (ADR-0062), and a note that says nothing else makes no card (ADR-0076).
//
// Whole clauses only, and a customer only by a name the session holds as a company. So "That's all
// they'll pay this year" and "That's it for the pilot" are neither.
import type { LinkIndex } from "./link";
import { normalizeName } from "./names";

const DONE = new Set([
  "thats everything",
  "thats everything i have",
  "thats everything ive got",
  "thats everything from me",
  "thats all",
  "thats all i have",
  "thats all ive got",
  "thats all from me",
  "thats all there is",
  "thats it",
  "thats it from me",
  "thats about it",
  "thats the lot",
  "thats a wrap",
  "thatll be all",
  "that would be all",
  "that will be all",
  "all done",
  "im done",
  "were done",
  "im finished",
  "im all done",
  "were all done",
  "nothing else",
  "nothing more",
  "end debrief",
  "end the debrief",
  "stop listening",
]);

/** The end of a customer's part, before its name. */
const DONE_WITH =
  /^(?:thats (?:all|it|everything)(?: i have| ive got)? (?:from|for|on|about)|that wraps up) (.+)$/i;
/** On to the next one, before its name. "Moving on from" isn't here: that may be giving one up. */
const ON_TO = /^(?:(?:lets )?mov(?:e|ing) on to|(?:now )?on to|next up is|next up|next is) (.+)$/i;

/** Words that can stand before or after the phrase without changing it. */
const LEADS = ["okay", "ok", "alright", "all right", "right", "so", "and", "well", "yeah", "yes"];
const MORE_LEADS = ["um", "uh", "great", "cool", "perfect", "i think", "i guess", "i believe"];
const TAILS = ["for now", "for today", "today", "for this one", "then", "really"];
const MORE_TAILS = ["i think", "i guess"];
const COURTESIES = ["thanks", "thank you", "thanks a lot", "thank you very much", "bye"];
const POLITE = new Set([...COURTESIES, ...LEADS, ...TAILS, ...MORE_TAILS]);

/** One space between words, no apostrophes, and `that is` as `thats`. Capitals stay: names have them. */
function plain(clause: string): string {
  return clause
    .replace(/['’]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\bthat is /i, "thats ")
    .replace(/\bi am /i, "im ")
    .replace(/\bwe are /i, "were ")
    .replace(/\bi have got\b/i, "ive got");
}

function strip(clause: string): string {
  let text = clause;
  for (let changed = true; changed; ) {
    changed = false;
    for (const lead of [...LEADS, ...MORE_LEADS]) {
      if (text.toLowerCase().startsWith(`${lead} `)) {
        text = text.slice(lead.length + 1);
        changed = true;
      }
    }
    for (const tail of [...TAILS, ...MORE_TAILS, ...COURTESIES]) {
      if (text.toLowerCase().endsWith(` ${tail}`)) {
        text = text.slice(0, -tail.length - 1);
        changed = true;
      }
    }
  }
  return text;
}

const clausesOf = (text: string): string[] =>
  text
    .split(/[.,!?;:—–]/)
    .map(plain)
    .filter((clause) => clause !== "");

const isPolite = (clause: string) => POLITE.has(clause.toLowerCase());

/**
 * Whether these words are a company the session holds, capitalized as a name is: a name or alias of
 * it, or the first words of one, at least two ("Blue Harbor" for "Blue Harbor Analytics").
 */
function isCompany(name: string | undefined, index: LinkIndex | null): boolean {
  if (name === undefined || index === null || !/^[\p{Lu}\p{N}]/u.test(name)) return false;
  const said = normalizeName(name);
  if (index.byForm.get(said)?.some(({ entity }) => entity.kind === "company")) return true;
  if (!said.includes(" ")) return false;
  return index.records.some(
    ({ entity }) =>
      entity.kind === "company" &&
      [entity.name, ...entity.aliases].some((full) => normalizeName(full).startsWith(`${said} `)),
  );
}

/** What the rep says they're done with: the whole debrief, or one company's part of it. */
export type DoneWith = "debrief" | "company";

function ends(clause: string, index: LinkIndex | null): DoneWith | null {
  const text = strip(clause);
  if (DONE.has(text.toLowerCase())) return "debrief";
  return isCompany(DONE_WITH.exec(text)?.[1], index) ? "company" : null;
}

const isQuestion = (text: string) => text.trimEnd().endsWith("?");

/**
 * What the rep says they're done with at the end of what was said, or null: its last clause is one
 * of the phrases above, give or take an "okay" or a "thanks". A question ("Is that everything?")
 * and a longer sentence ("That's everything she needed") aren't. With the session's records, being
 * done with one of its companies counts too, though the rep may go on to the next: "That's all from
 * Blue Harbor".
 */
export function saysDone(text: string, index: LinkIndex | null = null): DoneWith | null {
  if (isQuestion(text)) return null;
  const last = clausesOf(text).findLast((clause) => !isPolite(clause));
  return last === undefined ? null : ends(last, index);
}

/** Whether the words do nothing but end the debrief or a company's part of it, or start the next. */
export function onlyCloses(text: string, index: LinkIndex): boolean {
  if (text.includes("?")) return false;
  const clauses = clausesOf(text).filter((clause) => !isPolite(clause));
  return (
    clauses.length > 0 &&
    clauses.every((clause) => {
      if (ends(clause, index) !== null) return true;
      const next = strip(clause);
      return /^(?:lets )?mov(?:e|ing) on$/i.test(next) || isCompany(ON_TO.exec(next)?.[1], index);
    })
  );
}
