// When a hands-free turn is over (ADR 0061). The provider's end of turn says the rep went quiet, not
// that they were done: it can land in the middle of a sentence, and even after the next words have
// begun. So the engine keeps the turn open a little longer when the rep is already talking again,
// or when the words so far read as unfinished. Push-to-talk never comes here: a press is a turn.

/** Every wait counts from the end of the turn's last word, but `resumedMs`. */
export interface TurnHoldPolicy {
  /** How long words that read as unfinished wait for the rest of the sentence. */
  readonly unfinishedMs: number;
  /**
   * How long a turn waits for words while the voice detector hears speech again. A cap, because
   * the detector also hears a television.
   */
  readonly speakingMs: number;
  /**
   * Quiet shorter than this says nothing about whether the rep went on: the detector keeps
   * reporting speech for its own redemption time (1,200 ms) after the last sound.
   */
  readonly detectorTailMs: number;
  /** Once new words came, how long the turn waits for more before it ends without the provider. */
  readonly resumedMs: number;
}

export const TURN_HOLD: TurnHoldPolicy = {
  unfinishedMs: 2_500,
  speakingMs: 4_000,
  detectorTailMs: 1_200,
  resumedMs: 5_000,
};

const CLOSERS = new Set(['"', "'", "”", "’", ")", "]", " "]);

/** Whether the words end a sentence: with a period, a question mark, or an exclamation mark. */
export function readsFinished(text: string): boolean {
  let end = text.length;
  while (end > 0 && CLOSERS.has(text.charAt(end - 1))) end -= 1;
  const last = text.charAt(end - 1);
  if (last === "?" || last === "!") return true;
  return last === "." && text.charAt(end - 2) !== "."; // "..." trails off
}

export interface HeldTurn {
  /** The words read as a finished sentence, or the provider's text can't say. */
  readonly finished: boolean;
  /** The voice detector hears speech now. */
  readonly speaking: boolean;
  /** Since the end of the turn's last word, in ms. */
  readonly quietMs: number;
}

/** How much longer to keep the turn open, in ms; 0 ends it now. */
export function turnHoldMs(turn: HeldTurn, policy: TurnHoldPolicy = TURN_HOLD): number {
  const talkingAgain = turn.speaking && turn.quietMs >= policy.detectorTailMs;
  const until = talkingAgain ? policy.speakingMs : turn.finished ? 0 : policy.unfinishedMs;
  return Math.max(0, until - turn.quietMs);
}
