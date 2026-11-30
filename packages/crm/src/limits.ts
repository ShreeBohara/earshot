// Rate limits per connection (Phase 6 spec §4.6, decision 12; docs/adr/0040): the token buckets
// `ConnectionDO` keeps for each connection, so every call to one CRM account (a sync's writes, its
// live checks, and later the mirror's poll) shares one budget. Pure: the object passes its own
// clock, and keeps the buckets' state in memory, where losing it on eviction costs at most one
// burst the CRM's own 429 then slows.
//
// | Provider | Documented | Earshot's buckets (targets) |
// |---|---|---|
// | HubSpot | 100–190 calls per 10 s per app and account; search 5 a second | 90 calls per 10 s; 4 searches a second |
// | Twenty | 100 requests a minute (a self-host can change it) | 80 a minute, configurable per connection |
// | Attio | 100 reads and 25 writes a second | 80 reads and 20 writes a second |
// | Demo | none | none: the demo CRM never leaves Postgres |
import type { CrmProvider } from "@earshot/core";
import type { CallCost } from "./adapter";

/** A bucket: at most `capacity` calls, refilled evenly over `windowMs`. */
export interface BucketSpec {
  readonly capacity: number;
  readonly windowMs: number;
}

/** A provider's buckets, and which of them each kind of call takes a token from. */
export interface LimitSpec {
  readonly buckets: Readonly<Record<string, BucketSpec>>;
  readonly takes: Readonly<Record<CallCost["kind"], readonly string[]>>;
  /** How long a 429 without `Retry-After` pauses the connection (HubSpot sends none). */
  readonly pauseMs: number;
}

/** The default buckets for each CRM (targets, above). */
export const PROVIDER_LIMITS: Readonly<Record<Exclude<CrmProvider, "demo">, LimitSpec>> = {
  hubspot: {
    buckets: {
      calls: { capacity: 90, windowMs: 10_000 },
      search: { capacity: 4, windowMs: 1_000 },
    },
    takes: { read: ["calls"], write: ["calls"], search: ["calls", "search"] },
    pauseMs: 10_000,
  },
  twenty: {
    buckets: { calls: { capacity: 80, windowMs: 60_000 } },
    takes: { read: ["calls"], write: ["calls"], search: ["calls"] },
    pauseMs: 10_000,
  },
  attio: {
    buckets: {
      reads: { capacity: 80, windowMs: 1_000 },
      writes: { capacity: 20, windowMs: 1_000 },
    },
    takes: { read: ["reads"], write: ["writes"], search: ["reads"] },
    pauseMs: 1_000,
  },
};

/** Twenty's bucket with a self-host's own rate, per minute (a connection's setting). */
export function twentyLimits(perMinute: number): LimitSpec {
  if (!Number.isInteger(perMinute) || perMinute < 1 || perMinute > 10_000) {
    throw new RangeError("Twenty's rate is a whole number of calls a minute, from 1 to 10,000");
  }
  return {
    ...PROVIDER_LIMITS.twenty,
    buckets: { calls: { capacity: perMinute, windowMs: 60_000 } },
  };
}

interface BucketState {
  tokens: number;
  at: number;
}

/**
 * A connection's limiter: `reserve` takes a token from each bucket a call needs and says how long
 * to wait for it, so calls queue in the order they ask; `pause` stops every call until a time,
 * after a 429. Reservations are made at once (no await between reading and writing the state), so
 * two calls in one object never take the same token.
 */
export class Limiter {
  readonly #spec: LimitSpec;
  readonly #state = new Map<string, BucketState>();
  #pausedUntil = 0;

  constructor(spec: LimitSpec) {
    this.#spec = spec;
  }

  /** When the connection may call again after a pause; 0 when it isn't paused. */
  get pausedUntil(): number {
    return this.#pausedUntil;
  }

  /**
   * Takes a token for one call at `now`, and answers how long the caller must wait before making
   * it (0 when it may call at once). A bucket can go into debt: the next caller waits longer.
   */
  reserve(kind: CallCost["kind"], now: number): number {
    let wait = Math.max(0, this.#pausedUntil - now);
    for (const name of this.#spec.takes[kind]) {
      const spec = this.#spec.buckets[name];
      if (!spec) continue;
      const rate = spec.capacity / spec.windowMs;
      const state = this.#state.get(name) ?? { tokens: spec.capacity, at: now };
      const tokens = Math.min(spec.capacity, state.tokens + (now - state.at) * rate) - 1;
      this.#state.set(name, { tokens, at: now });
      if (tokens < 0) wait = Math.max(wait, Math.ceil(-tokens / rate));
    }
    return wait;
  }

  /** Wait for the reserved token and any provider pause imposed while the call was queued. */
  async waitForTurn(
    kind: CallCost["kind"],
    now: () => number,
    sleep: (ms: number) => Promise<void>,
  ): Promise<void> {
    const wait = this.reserve(kind, now());
    if (wait > 0) await sleep(wait);
    let remaining = this.pausedUntil - now();
    while (remaining > 0) {
      await sleep(remaining);
      remaining = this.pausedUntil - now();
    }
  }

  /** Stops every call until `until` (a 429's `Retry-After`, or the provider's own pause). */
  pause(until: number): void {
    this.#pausedUntil = Math.max(this.#pausedUntil, until);
  }

  /** The pause a 429 sets: its `Retry-After` when it said one, else the provider's own. */
  pauseFor(retryAfterMs: number | null): number {
    return retryAfterMs ?? this.#spec.pauseMs;
  }
}
