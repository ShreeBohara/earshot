// When a hands-free debrief looks finished (ADR 0062): the rep said so ("That's everything"), or
// nothing has been heard for a while. The screen then offers to end it, and listening pauses after
// a little more quiet, so an open microphone doesn't pick up the next conversation. Nothing here
// ends a debrief: only the rep does.

import type { DoneWith } from "@earshot/understanding/closing";

/** Why the screen asks "All done?": the rep said so, or it has been quiet. */
export type AllDoneReason = "said" | "quiet";

export interface QuietTiming {
  /** Quiet before the screen asks. The longest break in the two real debriefs was 23.6 s. */
  readonly promptMs: number;
  /** Quiet before listening pauses. */
  readonly pauseMs: number;
  /**
   * The same, after the rep said the debrief was over. Not after one customer's part of it: they may
   * be thinking about the next, and its first words would be lost.
   */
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
  #pauseMs = 0;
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

  /** The rep said they're done: ask at once, and pause sooner if it's with the whole debrief. */
  saidDone(done: DoneWith): void {
    if (this.#since === undefined) return;
    const { pauseMs, saidPauseMs } = this.#timing;
    this.#begin("said", true, done === "debrief" ? saidPauseMs : pauseMs);
    this.#options.onAsk("said");
  }

  #begin(reason: AllDoneReason, asked: boolean, pauseMs = this.#timing.pauseMs): void {
    this.#since = this.#options.now();
    this.#reason = reason;
    this.#pauseMs = pauseMs;
    this.#asked = asked;
    this.#check();
  }

  #check(): void {
    if (this.#since === undefined) return;
    const { promptMs, speechGraceMs } = this.#timing;
    const quietMs = this.#options.now() - this.#since;
    const pauseAt = this.#pauseMs;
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
