// Who made a promise (Phase 7 WP4; docs/adr/0059): the rep, or the people they sold to. The
// commitment ledger files each accepted commitment under Mine or Theirs by what this reads from the
// rep's own words. Pure, with no DOM and no Node APIs, like the rest of the package.
//
// THE READING. A promise has a promiser when its sentence says one, in a frame: a subject and a
// predicate that commits it.
//
//   - First person is the rep: "I'll send", "we owe them", "I promised", "our team will".
//   - A third party is the prospect: "they'll send", "Dana will", "their legal team owes us",
//     "the customer is sending".
//   - A request belongs to whoever is asked: "Dana asked us to" is the rep's, "we asked them to"
//     the prospect's; with no one named, the other side of who asks ("they need the pricing").
//   - Receiving flips it: "they'll get the pricing" is the rep's promise, "we'll get the redlines"
//     theirs ("get back to" and "get them the deck" don't receive).
//   - Reported speech: an inner frame decides ("Dana said we'd send it" is the rep's); a reporting
//     verb with nothing inside decides by its subject ("Dana told me the redlines are coming").
//   - A promise denied isn't one: "we never promised", "I didn't tell them", "we don't owe them"
//     are passed over. A negated modal still commits: "they won't need downtime" is a promise.
//   - Things aren't parties ("the migration will", "it'll"), and neither is "you".
//
// The quote's sentence is read up to the quote: the last frame that starts no later than the
// quote decides; failing that, a promising or reporting clause after it ("..., I promised them").
// Without a frame in the turn, the commitment's own text decides when it opens with one ("Dana
// will send the redlines"). Without either, the promise is the rep's, and assumed: the ledger
// marks it for the rep to confirm.
//
// A scanner over words, with no regular expression of its own (CodeQL's js/polynomial-redos): the
// words come from the normalizers' tokenizer, then each frame is a few lookups ahead.
import { type TextToken, tokenize } from "../normalize/text";

export type CommitmentOwner = "rep" | "prospect";

/** How the owner was read: from the words, or assumed for want of them. */
export type OwnerSource = "said" | "assumed";

export interface OwnerInput {
  /** The promise as the proposal states it: "Send Bryan Reilly the order form". */
  readonly text: string;
  /** Who it was made to or by, as said ("Bryan Reilly"), if anyone. */
  readonly counterpart?: string | null;
  /** The turn the promise was quoted from, and the quote's `[start, end)` in it. */
  readonly turn?: { readonly text: string; readonly span: readonly [number, number] } | null;
}

export interface OwnerReading {
  readonly owner: CommitmentOwner;
  readonly source: OwnerSource;
}

/** A word, its contractions split: "we'd" is "we" and "would", "won't" is "will" and "n't". */
interface Word {
  readonly key: string;
  readonly start: number;
  /** Written with a capital first letter. */
  readonly cap: boolean;
  /** The first word of its sentence. */
  readonly initial: boolean;
  /** A punctuation mark: only commas reach the scanner, which steps over them. */
  readonly punct: boolean;
}

type FrameKind = "modal" | "promise" | "report" | "request" | "progressive";

interface Frame {
  readonly start: number;
  readonly owner: CommitmentOwner;
  readonly kind: FrameKind;
}

const FILLERS: ReadonlySet<string> = new Set([
  "uh",
  "um",
  "uhm",
  "umm",
  "uhh",
  "er",
  "erm",
  "ah",
  "hmm",
  "mm",
]);

/** Words between a subject and its predicate, or a modal and its verb, that change nothing. */
const ADVERBS: ReadonlySet<string> = new Set([
  "also",
  "still",
  "probably",
  "definitely",
  "really",
  "actually",
  "just",
  "already",
  "both",
  "all",
  "totally",
  "certainly",
  "then",
  "hopefully",
  "likely",
  "absolutely",
  "surely",
  "personally",
  "basically",
  "literally",
  "honestly",
  "gladly",
  "happily",
  "finally",
  "eventually",
  "soon",
  "quickly",
  "now",
  "themselves",
  "ourselves",
  "myself",
  "himself",
  "herself",
  "each",
  "supposedly",
  "apparently",
  "officially",
]);

const NEGATORS: ReadonlySet<string> = new Set(["not", "never", "n't"]);
const MODALS: ReadonlySet<string> = new Set([
  "will",
  "would",
  "shall",
  "should",
  "can",
  "could",
  "must",
  "might",
  "may",
]);
const BE: ReadonlySet<string> = new Set(["am", "is", "are", "was", "were", "'s", "be"]);
const DO: ReadonlySet<string> = new Set(["do", "does", "did"]);
const HAVE: ReadonlySet<string> = new Set(["have", "has", "had"]);

/** Verbs that commit their subject. */
const PROMISE_VERBS: ReadonlySet<string> = new Set([
  "promise",
  "promised",
  "promises",
  "owe",
  "owes",
  "owed",
  "commit",
  "commits",
  "committed",
  "agree",
  "agreed",
  "agrees",
  "offer",
  "offered",
  "offers",
  "guarantee",
  "guaranteed",
  "guarantees",
  "swear",
  "swore",
  "sworn",
  "pledge",
  "pledged",
  "vow",
  "vowed",
  "volunteer",
  "volunteered",
]);

/** Verbs that report what someone said: their subject owns what's said, unless it says more. */
const REPORT_VERBS: ReadonlySet<string> = new Set([
  "said",
  "say",
  "says",
  "told",
  "tell",
  "tells",
  "mentioned",
  "mention",
  "mentions",
  "confirmed",
  "confirm",
  "confirms",
  "assured",
  "assure",
  "assures",
  "explained",
  "insisted",
  "emailed",
  "wrote",
  "texted",
  "let",
]);

/** Verbs that ask for something: the one asked owes it. */
const REQUEST_VERBS: ReadonlySet<string> = new Set([
  "asked",
  "ask",
  "asks",
  "want",
  "wants",
  "wanted",
  "need",
  "needs",
  "needed",
  "expect",
  "expects",
  "expected",
  "requested",
  "request",
  "requests",
  "require",
  "requires",
  "required",
]);

/** "-ing" words after a form of "be" that ask rather than do: "we're waiting on them". */
const REQUEST_ING: ReadonlySet<string> = new Set([
  "waiting",
  "counting",
  "relying",
  "depending",
  "expecting",
  "asking",
  "pushing",
  "chasing",
]);

/** "-ing" words after "be" that neither commit nor ask: "we're hoping", "they're thinking". */
const IDLE_ING: ReadonlySet<string> = new Set([
  "hoping",
  "thinking",
  "looking",
  "wondering",
  "feeling",
  "guessing",
  "assuming",
  "saying",
  "talking",
  "being",
  "having",
]);

/** Verbs a promise can open with when the rep drops the "I": "Promised them the pricing." */
const SUBJECT_DROP: ReadonlySet<string> = new Set([
  "promised",
  "owe",
  "told",
  "said",
  "agreed",
  "committed",
  "offered",
  "guaranteed",
  "swore",
  "pledged",
  "vowed",
]);

/** Words a sentence opens with before its subject: "So we'll send it", "Yeah, they owe us". */
const OPENERS: ReadonlySet<string> = new Set([
  "so",
  "and",
  "but",
  "also",
  "yeah",
  "yes",
  "okay",
  "ok",
  "oh",
  "well",
  "then",
  "plus",
  "anyway",
  "right",
  "now",
]);

const DETERMINERS: ReadonlySet<string> = new Set([
  "the",
  "a",
  "an",
  "some",
  "their",
  "our",
  "your",
  "its",
  "this",
  "that",
  "these",
  "those",
  "his",
  "my",
  "any",
  "all",
]);

const PARTY_NOUNS: ReadonlySet<string> = new Set([
  "customer",
  "customers",
  "client",
  "clients",
  "prospect",
  "prospects",
  "buyer",
  "buyers",
  "champion",
]);

const MONTHS_AND_DAYS: ReadonlySet<string> = new Set([
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "today",
  "tomorrow",
  "tonight",
]);

/** Words that are never a name, capitalized at a sentence's start or not. */
const NOT_NAMES: ReadonlySet<string> = new Set([
  ...FILLERS,
  ...ADVERBS,
  ...NEGATORS,
  ...MODALS,
  ...BE,
  ...DO,
  ...HAVE,
  ...PROMISE_VERBS,
  ...REPORT_VERBS,
  ...REQUEST_VERBS,
  ...OPENERS,
  ...DETERMINERS,
  ...MONTHS_AND_DAYS,
  "i",
  "we",
  "they",
  "he",
  "she",
  "it",
  "you",
  "me",
  "us",
  "them",
  "him",
  "her",
  "there",
  "here",
  "what",
  "who",
  "which",
  "when",
  "if",
  "send",
  "get",
  "let's",
]);

/** The most words a name runs to: "Summit Ridge Medical Group". */
const MAX_NAME_WORDS = 6;

const OBJECT_REP: ReadonlySet<string> = new Set(["us", "me"]);
const OBJECT_PROSPECT: ReadonlySet<string> = new Set(["them", "him", "her"]);
const SENTENCE_END: ReadonlySet<string> = new Set([".", "!", "?", ";"]);

const other = (owner: CommitmentOwner): CommitmentOwner => (owner === "rep" ? "prospect" : "rep");

/** Splits a word's contractions: what each part means, and where the word starts. */
function splitWord(key: string): string[] {
  switch (key) {
    case "won't":
    case "wont":
      return ["will", "n't"];
    case "can't":
    case "cant":
    case "cannot":
      return ["can", "n't"];
    case "shan't":
      return ["shall", "n't"];
    case "ain't":
      return ["is", "n't"];
    case "gonna":
      return ["going", "to"];
    case "gotta":
      return ["got", "to"];
    case "wanna":
      return ["want", "to"];
    case "dont":
      return ["do", "n't"];
    case "didnt":
      return ["did", "n't"];
    case "doesnt":
      return ["does", "n't"];
    case "theyll":
      return ["they", "will"];
    case "theyre":
      return ["they", "are"];
    case "theyd":
      return ["they", "would"];
  }
  if (key.endsWith("n't") && key.length > 3) return [key.slice(0, -3), "n't"];
  const apostrophe = key.lastIndexOf("'");
  if (apostrophe > 0) {
    const stem = key.slice(0, apostrophe);
    switch (key.slice(apostrophe)) {
      case "'ll":
        return [stem, "will"];
      case "'d":
        return [stem, "would"];
      case "'re":
        return [stem, "are"];
      case "'m":
        return [stem, "am"];
      case "'ve":
        return [stem, "have"];
      case "'s":
        return [stem, "'s"];
    }
  }
  return [key];
}

/** Whether a word is written with a capital first letter. */
function capitalized(raw: string): boolean {
  const first = raw.charAt(0);
  return first !== first.toLowerCase() && first === first.toUpperCase();
}

/** A text's words, split into sentences' worth by `initial`, with their contractions split. */
function wordsOf(tokens: readonly TextToken[]): Word[] {
  const words: Word[] = [];
  let initial = true;
  for (const token of tokens) {
    if (token.kind === "punct") {
      if (SENTENCE_END.has(token.raw)) initial = true;
      if (token.raw === ",") {
        words.push({ key: ",", start: token.start, cap: false, initial: false, punct: true });
      }
      continue;
    }
    const parts = splitWord(token.key);
    for (const [index, key] of parts.entries()) {
      if (key === "") continue;
      words.push({
        key,
        start: token.start,
        cap: index === 0 && capitalized(token.raw),
        initial: index === 0 && initial,
        punct: false,
      });
    }
    if (!FILLERS.has(token.key) && !OPENERS.has(token.key)) initial = false;
  }
  return words;
}

/** The scanner over one stretch of words, with the counterpart's words for spotting its name. */
class Scanner {
  readonly #words: readonly Word[];
  readonly #counterpart: readonly string[];

  constructor(words: readonly Word[], counterpart: readonly string[]) {
    this.#words = words;
    this.#counterpart = counterpart;
  }

  key(at: number): string | undefined {
    return this.#words[at]?.key;
  }

  /** The next word at or after `at` that isn't a comma, a filler, or (with `adverbs`) an adverb. */
  skip(at: number, adverbs = true): number {
    let k = at;
    for (;;) {
      const word = this.#words[k];
      if (!word) return k;
      if (word.punct || FILLERS.has(word.key) || (adverbs && ADVERBS.has(word.key))) k += 1;
      else return k;
    }
  }

  /** Whether the words from `at` spell a name: written with a capital, or the counterpart's. */
  #nameAt(at: number): number {
    const counterpart = this.#counterpart;
    if (counterpart.length > 0 && this.key(at) === counterpart[0]) {
      let k = at;
      for (const part of counterpart) {
        if (this.key(k) !== part) break;
        k += 1;
      }
      return k;
    }
    // A name is a few words at most, so a page of capitals can't make the scan quadratic.
    let k = at;
    while (k < at + MAX_NAME_WORDS) {
      const word = this.#words[k];
      if (!word || word.punct || !word.cap || word.key === "i") break;
      if (MONTHS_AND_DAYS.has(word.key)) break;
      if (word.initial && NOT_NAMES.has(word.key)) break;
      k += 1;
    }
    return k;
  }

  /** Up to three words of a noun after a possessive: "our [legal team] will". */
  #nounsAfter(at: number): number {
    let k = at;
    while (k < at + 3) {
      const key = this.key(k);
      if (key === undefined || key === "," || NOT_NAMES.has(key) || key === "n't") break;
      k += 1;
    }
    return k;
  }

  /** A subject at `at`: whose side it's on, and the word after it; null when there's none. */
  subject(at: number, pair = true): { owner: CommitmentOwner; end: number } | null {
    const key = this.key(at);
    if (key === undefined) return null;
    let owner: CommitmentOwner | null = null;
    let end = at + 1;
    if (key === "i" || key === "we") owner = "rep";
    else if (key === "they" || key === "he" || key === "she") owner = "prospect";
    else if (key === "our" || key === "my" || key === "their" || key === "his" || key === "her") {
      end = this.#nounsAfter(at + 1);
      if (end === at + 1) return null;
      owner = key === "our" || key === "my" ? "rep" : "prospect";
    } else if (key === "the" && PARTY_NOUNS.has(this.key(at + 1) ?? "")) {
      owner = "prospect";
      end = at + 2;
    } else {
      const name = this.#nameAt(at);
      if (name === at) return null;
      owner = "prospect";
      end = name;
      // "Acme's legal team owes us": a possessive name, then its noun.
      if (this.key(end) === "'s" && !this.#isAfterIs(end + 1)) {
        const nouns = this.#nounsAfter(end + 1);
        if (nouns > end + 1) end = nouns;
      }
    }
    // "Dana and I", "we and their team": a pair with the rep in it is the rep's.
    if (pair && this.key(end) === "and") {
      const second = this.subject(end + 1, false);
      if (second)
        return {
          owner: owner === "rep" || second.owner === "rep" ? "rep" : owner,
          end: second.end,
        };
    }
    return { owner, end };
  }

  /** Whether the words at `at` read as what follows "is": "Dana's sending", "Dana's on it". */
  #isAfterIs(at: number): boolean {
    const k = this.skip(at);
    const key = this.key(k);
    if (key === undefined) return false;
    return (
      key === "going" || key === "on" || key === "not" || (key.endsWith("ing") && key.length > 4)
    );
  }

  /** Who an object at `at` is: "asked [us] to", "waiting on [Dana]"; null for a thing or none. */
  object(at: number): CommitmentOwner | null {
    const k = this.skip(at);
    const key = this.key(k);
    if (key === undefined) return null;
    if (OBJECT_REP.has(key)) return "rep";
    if (OBJECT_PROSPECT.has(key)) return "prospect";
    const subject = this.subject(k);
    return subject ? subject.owner : null;
  }

  /**
   * Whether the verb at `at` receives rather than gives: "receive", "get" before a thing ("get
   * the pricing"), "hear back" or "hear from". Not "get back to", "get them the deck", "get it".
   */
  receives(at: number): boolean {
    const k = this.skip(at);
    const key = this.key(k);
    if (key === "receive" || key === "receiving" || key === "received") return true;
    if (key === "hear" || key === "hearing") {
      const next = this.key(k + 1);
      return next === "back" || next === "from";
    }
    if (key === "get" || key === "getting" || key === "got") {
      const next = this.key(this.skip(k + 1));
      return next !== undefined && (DETERMINERS.has(next) || isNumber(next));
    }
    return false;
  }

  /**
   * The predicate after a subject at `at`: what kind of frame it makes, whose it is, and whether
   * it's a denied promise. Null when the words there don't commit anyone.
   */
  predicate(
    at: number,
    owner: CommitmentOwner,
  ): { kind: FrameKind; owner: CommitmentOwner; denied: boolean } | null {
    let k = this.skip(at);
    let negated = false;
    const negation = () => {
      k = this.skip(k);
      while (NEGATORS.has(this.key(k) ?? "")) {
        negated = true;
        k = this.skip(k + 1);
      }
    };
    negation();
    const key = this.key(k);
    if (key === undefined) return null;

    if (MODALS.has(key)) {
      k += 1;
      negation();
      // "We'll have to", "they'd be able to": still the subject's.
      const flipped = this.receives(k);
      return { kind: "modal", owner: flipped ? other(owner) : owner, denied: false };
    }
    if (DO.has(key)) {
      k += 1;
      negation();
      return this.#verb(k, owner, negated);
    }
    if (HAVE.has(key) || key === "got") {
      // "We have to", "we've got to", "they've gotta".
      let next = this.skip(k + 1);
      if (this.key(next) === "got") next = this.skip(next + 1);
      if (this.key(next) === "to") {
        return {
          kind: "modal",
          owner: this.receives(next + 1) ? other(owner) : owner,
          denied: false,
        };
      }
      k += 1;
      negation();
      const verb = this.key(k);
      if (verb !== undefined && (PROMISE_VERBS.has(verb) || REPORT_VERBS.has(verb))) {
        return this.#verb(k, owner, negated);
      }
      return null;
    }
    if (BE.has(key)) {
      k += 1;
      negation();
      const next = this.key(k);
      if (next === undefined) return null;
      if (next === "going" && this.key(k + 1) === "to") {
        return { kind: "modal", owner: this.receives(k + 2) ? other(owner) : owner, denied: false };
      }
      if (next === "on" && this.key(k + 1) === "it") {
        return { kind: "progressive", owner, denied: false };
      }
      if (REQUEST_ING.has(next)) return this.#request(k + 1, owner, negated);
      if (next === "planning" && this.key(k + 1) === "to") {
        return { kind: "modal", owner, denied: false };
      }
      if (next.endsWith("ing") && next.length > 4 && !IDLE_ING.has(next)) {
        return {
          kind: "progressive",
          owner: this.receives(k) ? other(owner) : owner,
          denied: false,
        };
      }
      // "We're committed to", "they're supposed to".
      if (PROMISE_VERBS.has(next)) return this.#verb(k, owner, negated);
      if (next === "supposed" && this.key(k + 1) === "to") {
        return { kind: "modal", owner, denied: false };
      }
      return null;
    }
    return this.#verb(k, owner, negated);
  }

  /** A main verb at `at`: a promise, a report, a request, or nothing that commits. */
  #verb(
    at: number,
    owner: CommitmentOwner,
    negated: boolean,
  ): { kind: FrameKind; owner: CommitmentOwner; denied: boolean } | null {
    const key = this.key(at);
    if (key === undefined) return null;
    if (PROMISE_VERBS.has(key)) return { kind: "promise", owner, denied: negated };
    if (REPORT_VERBS.has(key)) return { kind: "report", owner, denied: negated };
    if (REQUEST_VERBS.has(key)) {
      // "We need to send", "they want to see": an intention, not a request.
      if (this.key(at + 1) === "to") {
        if (key.startsWith("need") || key.startsWith("require")) {
          return { kind: "modal", owner, denied: negated };
        }
        const wanted = this.key(at + 2);
        const receive = wanted !== undefined && WANT_TO_RECEIVE.has(wanted);
        return { kind: "modal", owner: receive ? other(owner) : owner, denied: negated };
      }
      return this.#request(at + 1, owner, negated);
    }
    if (key === "plan" || key === "plans" || key === "intend" || key === "intends") {
      return this.key(at + 1) === "to" ? { kind: "modal", owner, denied: negated } : null;
    }
    return null;
  }

  /** A request: whoever it asks owes it, else the other side of who asks. */
  #request(
    at: number,
    owner: CommitmentOwner,
    negated: boolean,
  ): { kind: FrameKind; owner: CommitmentOwner; denied: boolean } {
    let k = this.skip(at);
    const preposition = this.key(k);
    if (preposition === "on" || preposition === "for") k += 1;
    const asked = this.object(k);
    return { kind: "request", owner: asked ?? other(owner), denied: negated };
  }
}

/** "They want to [see] the ROI model": wanting these receives. */
const WANT_TO_RECEIVE: ReadonlySet<string> = new Set([
  "see",
  "get",
  "receive",
  "review",
  "hear",
  "know",
  "have",
  "look",
  "read",
]);

function isNumber(key: string): boolean {
  if (key === "") return false;
  for (let i = 0; i < key.length; i += 1) {
    const code = key.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

/** Every frame in the words, in order, denied promises left out. */
function framesOf(words: readonly Word[], counterpart: readonly string[]): Frame[] {
  const scanner = new Scanner(words, counterpart);
  const frames: Frame[] = [];
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at];
    if (!word || word.punct || FILLERS.has(word.key)) continue;
    // "Promised them the pricing": the rep, without the "I".
    if (word.initial && SUBJECT_DROP.has(word.key)) {
      frames.push({ start: word.start, owner: "rep", kind: "promise" });
      continue;
    }
    const subject = scanner.subject(at);
    if (!subject) continue;
    const predicate = scanner.predicate(subject.end, subject.owner);
    if (!predicate || predicate.denied) continue;
    frames.push({ start: word.start, owner: predicate.owner, kind: predicate.kind });
  }
  return frames;
}

/** The counterpart's words, for spotting its name in a lowercase transcript. */
function counterpartWords(counterpart: string | null | undefined): string[] {
  if (!counterpart) return [];
  return tokenize(counterpart)
    .filter((token) => token.kind === "word")
    .map((token) => token.key);
}

/** The owner the turn says: its quote's sentence, read up to the quote. */
function fromTurn(
  turn: { readonly text: string; readonly span: readonly [number, number] },
  counterpart: readonly string[],
): CommitmentOwner | null {
  const [start, end] = turn.span;
  if (!(start >= 0 && end > start && end <= turn.text.length)) return null;
  const tokens = tokenize(turn.text);
  // The quote's sentence: from the last full stop before the quote to the next one after it.
  let first = 0;
  let last = tokens.length;
  for (const [index, token] of tokens.entries()) {
    if (token.kind !== "punct" || !SENTENCE_END.has(token.raw)) continue;
    if (token.end <= start) first = index + 1;
    else if (token.start >= end) {
      last = index;
      break;
    }
  }
  const frames = framesOf(wordsOf(tokens.slice(first, last)), counterpart);
  let decided: Frame | undefined;
  for (const frame of frames) {
    if (frame.start <= start) decided = frame;
  }
  if (decided) return decided.owner;
  // "The migration won't need any downtime, I promised them": a promise or a report after it.
  const after = frames.find(
    (frame) => frame.start >= end && (frame.kind === "promise" || frame.kind === "report"),
  );
  return after?.owner ?? null;
}

/** The owner the commitment's own text says, when it opens with its promiser. */
function fromText(text: string, counterpart: readonly string[]): CommitmentOwner | null {
  const tokens = tokenize(text);
  const words = wordsOf(tokens);
  const opening = words.find(
    (word) => !word.punct && !FILLERS.has(word.key) && !OPENERS.has(word.key),
  );
  if (!opening) return null;
  const frame = framesOf(words, counterpart)[0];
  return frame && frame.start === opening.start ? frame.owner : null;
}

/**
 * Who made the promise: the rep or the prospect, said in the words, or the rep, assumed, when
 * nothing says (the module comment has the rules).
 */
export function inferOwner(input: OwnerInput): OwnerReading {
  const counterpart = counterpartWords(input.counterpart);
  const said =
    (input.turn ? fromTurn(input.turn, counterpart) : null) ?? fromText(input.text, counterpart);
  return said ? { owner: said, source: "said" } : { owner: "rep", source: "assumed" };
}
