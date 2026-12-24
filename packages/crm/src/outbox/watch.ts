// When to look for stuck jobs, and when to stop looking (docs/adr/0075). A look opens the database,
// and a database that's asleep costs nothing, so Earshot looks only while there may be something to
// find. A signed-in request, or a seal that made jobs, puts a workspace on the watch. From then on
// one check at a time covers every watched workspace:
//
// - every minute while somebody is there;
// - once they've gone, only while something is still open, each wait half as long as they've been
//   gone;
// - for about an hour. The edge Worker's hourly sweep finds what's left.
//
// It's written over a store, as the outbox is, so the edge Worker's `WatchDO` and the tests' fake
// clock run the same code.

/** The time between checks while somebody is there, and how long a request counts as being there. */
export const WATCH_EVERY_MS = 60_000;

/** How long a workspace with something still open is watched after its last request. */
export const WATCH_FOR_MS = 60 * 60_000;

/** The watched workspaces, and when each was last active, in ms. */
export type Watched = Readonly<Record<string, number>>;

/** One look at the watched workspaces. Answers the ones with nothing left to do. */
export type WatchCheck = (workspaceIds: readonly string[]) => Promise<ReadonlySet<string>>;

/** Where the watch keeps its state: a Durable Object's storage, or a test's memory. */
export interface WatchStore {
  read(): Promise<Watched>;
  /** When the next check is due, in ms; null when none is. */
  next(): Promise<number | null>;
  /** Keeps the state and books the next check, together. Null cancels it. */
  write(watched: Watched, next: number | null): Promise<void>;
}

/**
 * What to go on watching after the check that started `at`, and when to look next; null to stop. A
 * settled workspace leaves the watch, unless somebody was there in the minute before that check or
 * has come in since: what they've just approved may have come too late for it.
 */
export function afterCheck(
  watched: Watched,
  settled: ReadonlySet<string>,
  at: number,
): { readonly watched: Watched; readonly next: number | null } {
  const kept = Object.entries(watched).filter(([workspaceId, activeAt]) => {
    const gone = at - activeAt;
    return gone < WATCH_EVERY_MS || (gone < WATCH_FOR_MS && !settled.has(workspaceId));
  });
  if (kept.length === 0) return { watched: {}, next: null };
  const gone = at - Math.max(...kept.map(([, activeAt]) => activeAt));
  const wait = Math.max(WATCH_EVERY_MS, Math.round(gone / 2));
  return { watched: Object.fromEntries(kept), next: at + wait };
}

/** Somebody is using a workspace: it's checked within a minute, or now if no check was due by then. */
export async function markActive(
  store: WatchStore,
  workspaceId: string,
  now: number,
): Promise<void> {
  const watched = await store.read();
  const next = await store.next();
  const soon = next !== null && next <= now + WATCH_EVERY_MS;
  await store.write({ ...watched, [workspaceId]: now }, soon ? next : now);
}

/**
 * The check that's due. The next one is booked before it starts, as if it found nothing settled, so
 * a check that throws or dies half way is never the last.
 */
export async function runWatch(
  store: WatchStore,
  check: WatchCheck,
  now: () => number,
): Promise<void> {
  const at = now();
  const watched = await store.read();
  const planned = afterCheck(watched, new Set(), at);
  await store.write(planned.watched, planned.next);
  const settled = await check(Object.keys(watched));
  // Read again: somebody may have come in while it looked.
  const after = afterCheck(await store.read(), settled, at);
  await store.write(after.watched, after.next);
}
