// The calendar sync's share of the minute tick (Phase 7 WP5a, docs/adr/0060): one phase each for
// the addresses most overdue (fetch and cut, a parse step, or store), so no tick does more than a
// few milliseconds of calendar work and a large calendar takes a few ticks.
//
// The fetch is workerd's own `fetch`, passed explicitly: a Worker's fetch can't reach private or
// internal addresses (loopback, RFC 1918, link-local, the metadata address) whatever a calendar's
// name resolves to, so with @earshot/calendar's address guards, checked on every redirect, a
// pasted address can only reach the public internet. Never Node's fetch, which can.
import { type CalendarDb, createPoolDb, syncDueCalendarFeeds } from "@earshot/db";
import { calendarMasterKey } from "@earshot/keys/server";
import { isDevelopment } from "../config";

/** Addresses a tick advances by a phase each, unless `EARSHOT_CALENDAR_FEEDS_PER_TICK` says. */
export const CALENDAR_FEEDS_PER_TICK = 3;

/** The settings the calendar cron reads: env.d.ts's, as a plain type the Node tests share. */
export interface CalendarCronEnv {
  readonly DATABASE_URL?: string | undefined;
  readonly DEPLOY_ENV?: string | undefined;
  readonly EARSHOT_CRM_MASTER_KEY?: string | undefined;
  readonly EARSHOT_CALENDAR_FEEDS_PER_TICK?: string | undefined;
}

/**
 * How many addresses a tick advances: `EARSHOT_CALENDAR_FEEDS_PER_TICK` (1 to 20), else 3. On
 * Workers Free, whose 10 ms of CPU a tick shares with the sweep and the mirror, set it to 1.
 */
export function calendarFeedsPerTick(
  env: Pick<CalendarCronEnv, "EARSHOT_CALENDAR_FEEDS_PER_TICK">,
): number {
  const value = Number(env.EARSHOT_CALENDAR_FEEDS_PER_TICK?.trim() || CALENDAR_FEEDS_PER_TICK);
  return Number.isInteger(value) && value >= 1 && value <= 20 ? value : CALENDAR_FEEDS_PER_TICK;
}

export interface CalendarCronDeps {
  /** Sends the calendar fetch's requests: workerd's own fetch in production. */
  readonly fetch: (request: Request) => Promise<Response>;
  readonly connect: (url: string) => CalendarDb & { $client: { end(): Promise<void> } };
}

/** The production dependencies: workerd's fetch, and a pooled connection. */
export function calendarCronDeps(): CalendarCronDeps {
  return { fetch: (request) => globalThis.fetch(request), connect: createPoolDb };
}

/** Runs the tick's calendar phases. Without a database it does nothing. */
export async function runCalendarCron(
  env: CalendarCronEnv,
  deps: CalendarCronDeps = calendarCronDeps(),
): Promise<void> {
  if (!env.DATABASE_URL?.trim()) return;
  // A missing or unusable key fails each address as `no_key`, which Settings → Calendar shows;
  // they recover by themselves once the key is right.
  const masterKey = await calendarMasterKey(env, { development: isDevelopment(env) }).catch(
    () => null,
  );
  const db = deps.connect(env.DATABASE_URL);
  try {
    await syncDueCalendarFeeds({
      db,
      fetch: deps.fetch,
      masterKey,
      limit: calendarFeedsPerTick(env),
    });
  } finally {
    await db.$client.end();
  }
}
