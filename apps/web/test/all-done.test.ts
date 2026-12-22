import { describe, expect, it } from "vitest";
import { type AllDoneReason, QUIET_TIMING, QuietWatch, saysDone } from "@/lib/capture/all-done";
import { ManualClock } from "./support/manual-clock";

describe("saysDone", () => {
  it.each([
    "That's everything.",
    "That’s everything",
    "that is everything",
    "Okay, that's it, thanks.",
    "So I think that's all for now.",
    "I promised them a plan by Friday. That's all I've got.",
    "Send the plan by Friday, and that's it.",
    "Alright, I'm done.",
    "All done!",
    "Nothing else, thank you.",
    "End the debrief.",
  ])("%s", (text) => {
    expect(saysDone(text)).toBe(true);
  });

  it.each([
    "",
    "Thanks.",
    "Is that everything?",
    "That's everything she needed from us.",
    "They said that's it for this quarter's budget.",
    "The deal is all done but the signature.",
    "That's everything. One more thing, move the close date.",
    "I promised Allen Foster an onboarding plan by the end of the week.",
  ])("not: %s", (text) => {
    expect(saysDone(text)).toBe(false);
  });
});

describe("QuietWatch", () => {
  function setup() {
    const clock = new ManualClock();
    const log: string[] = [];
    let speaking = false;
    const watch = new QuietWatch({
      now: () => clock.now(),
      timers: {
        setTimeout: (callback, ms) => clock.setTimeout(callback, ms),
        clearTimeout: (handle) => clock.clearTimeout(handle),
      },
      speaking: () => speaking,
      onAsk: (reason: AllDoneReason) => log.push(`ask ${reason} ${clock.now()}`),
      onPause: (reason: AllDoneReason) => log.push(`pause ${reason} ${clock.now()}`),
    });
    return {
      clock,
      log,
      watch,
      speak: (on: boolean) => {
        speaking = on;
      },
    };
  }

  it("asks after 30 s of quiet and pauses after 60 s, once", async () => {
    const t = setup();
    t.watch.start();
    await t.clock.advance(200_000);
    expect(t.log).toEqual(["ask quiet 30000", "pause quiet 60000"]);
  });

  it("starts over with every word, so the longest real break between lines doesn't ask", async () => {
    const t = setup();
    t.watch.start();
    for (let i = 0; i < 5; i++) {
      await t.clock.advance(23_600);
      t.watch.restart();
    }
    expect(t.log).toEqual([]);
  });

  it("asks at once when the rep says they're done, and pauses 10 s later", async () => {
    const t = setup();
    t.watch.start();
    await t.clock.advance(5_000);
    t.watch.saidDone();
    await t.clock.advance(60_000);
    expect(t.log).toEqual(["ask said 5000", "pause said 15000"]);
  });

  it("goes on listening when they talk on after that", async () => {
    const t = setup();
    t.watch.start();
    t.watch.saidDone();
    await t.clock.advance(9_000);
    t.watch.restart();
    await t.clock.advance(29_000);
    expect(t.log).toEqual(["ask said 0"]);
  });

  it("waits for the words of speech heard at the last moment, but not for a television", async () => {
    const t = setup();
    t.watch.start();
    await t.clock.advance(59_000);
    t.speak(true);
    await t.clock.advance(QUIET_TIMING.speechGraceMs);
    expect(t.log).toEqual(["ask quiet 30000"]);
    await t.clock.advance(2_000);
    expect(t.log).toEqual(["ask quiet 30000", "pause quiet 65000"]);
  });

  it("does nothing while it's off", async () => {
    const t = setup();
    t.watch.restart();
    t.watch.saidDone();
    await t.clock.advance(120_000);
    t.watch.start();
    t.watch.stop();
    await t.clock.advance(120_000);
    expect(t.log).toEqual([]);
  });
});
