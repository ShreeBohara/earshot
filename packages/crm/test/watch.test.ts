// The watch's rule on the engine's clock (docs/adr/0075): when it looks, and when it stops. The
// outbox under the watch is in outbox.test.ts, and under every fault in `@earshot/db`'s chaos test.
import type { WatchCheck } from "@earshot/crm/outbox";
import { MemoryWatch, WorkflowEngine } from "@earshot/crm/testing";
import { expect, it } from "vitest";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const START = new Date("2026-11-25T12:00:00.000Z");

function setup(check: (ids: readonly string[], nth: number) => ReturnType<WatchCheck>) {
  const engine = new WorkflowEngine<never>(async () => undefined, { seed: 1, start: START });
  /** The workspaces each check looked at. */
  const looked: (readonly string[])[] = [];
  const watch = new MemoryWatch(engine, (ids) => check(ids, looked.push(ids)));
  return {
    engine,
    watch,
    looked,
    /** A signed-in request, some seconds in. */
    request: (workspaceId: string, seconds: number) =>
      engine.spawn("request", () => watch.active(workspaceId), seconds * 1_000),
    /** When each check started, in seconds. */
    times: () => watch.checks.map((at) => (at.getTime() - START.getTime()) / 1_000),
  };
}

const settled = async (ids: readonly string[]) => new Set(ids);
const open = async () => new Set<string>();

it("looks at once when somebody comes, each minute while they're there, then stops", async () => {
  const { engine, watch, request, times } = setup(settled);
  for (let seconds = 10; seconds <= 285; seconds += 25) request(A, seconds);
  await engine.runUntilIdle();
  expect(times()).toEqual([10, 70, 130, 190, 250, 310, 370]);
  expect(watch.asleep).toBe(true);
});

it("follows up what's still open, less and less often, for about an hour", async () => {
  const { engine, watch, request, times } = setup(open);
  request(A, 0);
  await engine.runUntilIdle();
  expect(times().map((seconds) => Number((seconds / 60).toFixed(1)))).toEqual([
    0, 1, 2, 3, 4.5, 6.8, 10.1, 15.2, 22.8, 34.2, 51.3, 76.9,
  ]);
  expect(watch.asleep).toBe(true);
});

it("looks again after a check that failed", async () => {
  const { engine, watch, request, times } = setup(async (ids, nth) => {
    if (nth <= 2) throw new Error("the database didn't answer");
    return settled(ids);
  });
  request(A, 0);
  await engine.runUntilIdle();
  expect(watch.errors).toHaveLength(2);
  expect(times()).toEqual([0, 60, 120]);
  expect(watch.asleep).toBe(true);
});

it("books the next check before it looks, in case it dies half way", async () => {
  const booked: (number | null)[] = [];
  const { engine, watch, request } = setup(async (ids) => {
    booked.push(await watch.next());
    return settled(ids);
  });
  request(A, 0);
  await engine.runUntilIdle();
  expect(booked).toEqual([START.getTime() + 60_000, START.getTime() + 120_000]);
  expect(watch.asleep).toBe(true);
});

it("doesn't lose somebody who comes in while it looks", async () => {
  const { engine, watch, request, looked, times } = setup(async (ids, nth) => {
    if (nth < 5) return open();
    // The last open thing has settled, so this check would be the last one.
    if (nth === 5) await watch.active(B);
    return settled(ids);
  });
  request(A, 0);
  await engine.runUntilIdle();
  expect(times()).toEqual([0, 60, 120, 180, 270, 330]);
  expect(looked.slice(4)).toEqual([[A], [B]]);
  expect(watch.asleep).toBe(true);
});

it("looks at once for somebody new, however long it was going to wait for the others", async () => {
  const { engine, request, looked, times } = setup(async () => new Set([B]));
  request(A, 0);
  request(B, 1_000);
  await engine.runUntilIdle();
  const at = times().indexOf(1_000);
  // A's next check wasn't due until 1,367 s. B leaves once it's settled, and A is still followed.
  expect(times().slice(at - 1, at + 3)).toEqual([911.25, 1_000, 1_060, 1_590]);
  expect(looked.slice(at - 1, at + 3)).toEqual([[A], [A, B], [A, B], [A]]);
});
