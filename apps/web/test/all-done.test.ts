import { describe, expect, it } from "vitest";
import { type AllDoneReason, QUIET_TIMING, QuietWatch } from "@/lib/capture/all-done";
import { ManualClock } from "./support/manual-clock";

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
    t.watch.saidDone("debrief");
    await t.clock.advance(60_000);
    expect(t.log).toEqual(["ask said 5000", "pause said 15000"]);
  });

  it("asks at once after one customer too, but gives the usual minute to go on to the next", async () => {
    const t = setup();
    t.watch.start();
    await t.clock.advance(5_000);
    t.watch.saidDone("company");
    await t.clock.advance(59_000);
    expect(t.log).toEqual(["ask said 5000"]);
    await t.clock.advance(60_000);
    expect(t.log).toEqual(["ask said 5000", "pause said 65000"]);
  });

  it("goes on listening when they talk on after that", async () => {
    const t = setup();
    t.watch.start();
    t.watch.saidDone("debrief");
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
    t.watch.saidDone("debrief");
    await t.clock.advance(120_000);
    t.watch.start();
    t.watch.stop();
    await t.clock.advance(120_000);
    expect(t.log).toEqual([]);
  });
});
