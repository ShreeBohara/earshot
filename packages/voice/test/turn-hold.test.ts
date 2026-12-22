import { describe, expect, it } from "vitest";
import { readsFinished, TURN_HOLD, turnHoldMs } from "../src/engines/debrief/turn-hold";

describe("readsFinished", () => {
  it.each([
    "So mark it closed won.",
    "Is that right?",
    "Done!",
    "They said “not yet.”",
    "(Call them.) ",
  ])("%s", (text) => {
    expect(readsFinished(text)).toBe(true);
  });

  it.each([
    "Allen Foster, their COO,",
    "countersigned the site rollout",
    "countersigned this...",
    "countersigned this…",
    "the amount:",
    "and —",
    "",
    '"',
  ])("not %s", (text) => {
    expect(readsFinished(text)).toBe(false);
  });
});

describe("turnHoldMs", () => {
  const wait = (finished: boolean, speaking: boolean, quietMs: number) =>
    turnHoldMs({ finished, speaking, quietMs });

  it("ends a finished turn at once", () => {
    expect(wait(true, false, 1_300)).toBe(0);
    // Flux can end a turn 260 ms after the last word: the detector's own tail isn't the rep.
    expect(wait(true, true, 260)).toBe(0);
  });

  it("keeps a turn open for a rep who is talking again, up to a cap", () => {
    expect(wait(true, true, 1_300)).toBe(TURN_HOLD.speakingMs - 1_300);
    expect(wait(true, true, 4_100)).toBe(0);
  });

  it("waits for the rest of an unfinished sentence, less than the shortest real break", () => {
    expect(wait(false, false, 1_300)).toBe(1_200);
    expect(wait(false, false, 2_600)).toBe(0);
    expect(TURN_HOLD.unfinishedMs).toBeGreaterThan(1_100);
    expect(TURN_HOLD.unfinishedMs).toBeLessThan(3_410);
  });
});
