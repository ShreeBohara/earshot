// When a hands-free debrief looks finished (ADR 0062): the rep said so ("That's everything"), or
// nothing has been heard for a while. The screen then offers to end it, and listening pauses after
// a little more quiet, so an open microphone doesn't pick up the next conversation. Nothing here
// ends a debrief: only the rep does.

/** Why the screen asks "All done?": the rep said so, or it has been quiet. */
export type AllDoneReason = "said" | "quiet";

export interface QuietTiming {
  /** Quiet before the screen asks. The longest break in the two real debriefs was 23.6 s. */
  readonly promptMs: number;
  /** Quiet before listening pauses. */
  readonly pauseMs: number;
  /** The same, after the rep said they were done. */
  readonly saidPauseMs: number;
  /**
   * How much longer to wait when the voice detector hears speech at that moment: its words may be
   * on their way. A cap, because the detector also hears a television.
   */
  readonly speechGraceMs: number;
}

export const QUIET_TIMING: QuietTiming = {
  promptMs: 30_000,
  pauseMs: 60_000,
  saidPauseMs: 10_000,
  speechGraceMs: 5_000,
};

const DONE = new Set(
  [
    "that's everything",
    "that's everything i have",
    "that's everything i've got",
    "that's everything from me",
    "that's all",
    "that's all i have",
    "that's all i've got",
    "that's all from me",
    "that's all there is",
    "that's it",
    "that's it from me",
    "that's about it",
    "that's the lot",
    "that's a wrap",
    "that'll be all",
    "that would be all",
    "that will be all",
    "all done",
    "i'm done",
    "we're done",
    "i'm finished",
    "i'm all done",
    "we're all done",
    "nothing else",
    "nothing more",
    "end debrief",
    "end the debrief",
    "stop listening",
  ].map((phrase) => phrase.replaceAll("'", "")),
);

/** Words that can stand before or after the phrase without changing it. */
const LEADS = ["okay", "ok", "alright", "all right", "right", "so", "and", "well", "yeah", "yes"];
const MORE_LEADS = ["um", "uh", "great", "cool", "perfect", "i think", "i guess", "i believe"];
const TAILS = ["for now", "for today", "for this one", "then", "really", "i think", "i guess"];
const COURTESIES = ["thanks", "thank you", "thanks a lot", "thank you very much", "bye"];

/** Lower case, one space between words, no apostrophes, and `that is` as `thats`. */
function plain(clause: string): string {
  return ` ${clause.toLowerCase().replaceAll("'", "").replaceAll("’", "")} `
    .split(" ")
    .filter((word) => word !== "")
    .join(" ")
    .replace("that is ", "thats ")
    .replace("i am ", "im ")
    .replace("we are ", "were ")
    .replace("i have got", "ive got");
}

function strip(clause: string): string {
  let text = clause;
  for (let changed = true; changed; ) {
    changed = false;
    for (const lead of [...LEADS, ...MORE_LEADS]) {
      if (text.startsWith(`${lead} `)) {
        text = text.slice(lead.length + 1);
        changed = true;
      }
    }
    for (const tail of [...TAILS, ...COURTESIES]) {
      if (text.endsWith(` ${tail}`)) {
        text = text.slice(0, -tail.length - 1);
        changed = true;
      }
    }
  }
  return text;
}

/**
 * Whether what was said ends with the rep saying they're done: its last clause is one of the
 * phrases above, give or take an "okay" or a "thanks". A question ("Is that everything?") and a
 * longer sentence ("That's everything she needed") aren't.
 */
export function saysDone(text: string): boolean {
  if (text.trimEnd().endsWith("?")) return false;
  const clauses = text
    .split(/[.,!?;:—–]/)
    .map(plain)
    .filter((clause) => clause !== "");
  const polite = new Set([...COURTESIES, ...LEADS, ...TAILS]);
  let last = clauses.pop();
  while (last !== undefined && polite.has(last)) last = clauses.pop();
  return last !== undefined && DONE.has(strip(last));
}

export interface QuietWatchOptions {
  readonly now: () => number;
  readonly timers: {
    setTimeout(callback: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
  /** Whether the voice detector hears speech now. */
  readonly speaking: () => boolean;
  /** Ask "All done?". */
  readonly onAsk: (reason: AllDoneReason) => void;
  /** Stop listening. The watch has stopped itself. */
  readonly onPause: (reason: AllDoneReason) => void;
  readonly timing?: QuietTiming;
}

/** The quiet clock of a hands-free debrief: it starts over with every word heard. */
export class QuietWatch {
  readonly #options: QuietWatchOptions;
  readonly #timing: QuietTiming;
  /** When the last word was heard; undefined while the watch is off. */
  #since: number | undefined;
  #reason: AllDoneReason = "quiet";
  #asked = false;
  #timer: unknown;

  constructor(options: QuietWatchOptions) {
    this.#options = options;
    this.#timing = options.timing ?? QUIET_TIMING;
  }

  /** Listening is on. Does nothing if the watch already runs. */
  start(): void {
    if (this.#since === undefined) this.#begin("quiet", false);
  }

  stop(): void {
    this.#since = undefined;
    this.#clear();
  }

  /** A word was heard, or the rep wants to go on: the quiet starts over. */
  restart(): void {
    if (this.#since !== undefined) this.#begin("quiet", false);
  }

  /** The rep said they're done: ask at once, and pause sooner. */
  saidDone(): void {
    if (this.#since === undefined) return;
    this.#begin("said", true);
    this.#options.onAsk("said");
  }

  #begin(reason: AllDoneReason, asked: boolean): void {
    this.#since = this.#options.now();
    this.#reason = reason;
    this.#asked = asked;
    this.#check();
  }

  #check(): void {
    if (this.#since === undefined) return;
    const { promptMs, pauseMs, saidPauseMs, speechGraceMs } = this.#timing;
    const quietMs = this.#options.now() - this.#since;
    const pauseAt = this.#reason === "said" ? saidPauseMs : pauseMs;
    if (quietMs >= pauseAt) {
      if (this.#options.speaking() && quietMs < pauseAt + speechGraceMs) {
        this.#wait(500);
        return;
      }
      this.stop();
      this.#options.onPause(this.#reason);
      return;
    }
    if (!this.#asked && quietMs >= promptMs) {
      this.#asked = true;
      this.#options.onAsk("quiet");
    }
    this.#wait((this.#asked ? pauseAt : promptMs) - quietMs);
  }

  #wait(ms: number): void {
    this.#clear();
    this.#timer = this.#options.timers.setTimeout(() => {
      this.#timer = undefined;
      this.#check();
    }, ms);
  }

  #clear(): void {
    if (this.#timer !== undefined) this.#options.timers.clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
