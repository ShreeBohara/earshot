// When a failed extraction is worth another try. A local seam: the spec gives this job to WP8's
// `retry` machine in `@earshot/voice/machines`, shared by SessionDO's LLM calls and the
// browser's token requests, which doesn't exist yet. Its targets are copied here: honor
// `Retry-After`, then exponential backoff with jitter, at most 3 attempts within an 8-second
// turn deadline. Swap `nextRetryDelay` for the machine when it lands.
import { MAX_MODEL_REJECTIONS, type ModelRejection } from "@earshot/core";
import type { ExtractionFailure } from "./errors";

export interface RetryPolicy {
  /** Extractions per turn, the first included. */
  readonly maxAttempts: number;
  /** The turn's deadline, from `turn_end`: no attempt starts or waits past it. */
  readonly deadlineMs: number;
  /** The first backoff, before jitter; it doubles with each attempt. */
  readonly baseDelayMs: number;
  /** The longest backoff, before jitter. */
  readonly maxDelayMs: number;
}

/** The spec's targets (WP8 `retry`). */
export const DEFAULT_RETRY_POLICY: RetryPolicy = Object.freeze({
  maxAttempts: 3,
  deadlineMs: 8_000,
  baseDelayMs: 250,
  maxDelayMs: 2_000,
});

/**
 * How long the device waits out a provider's rate limit, apart from the deadline above: that
 * bounds a slow provider, and a rate limit says when it ends. Groq's free plan allows 8,000 tokens
 * a minute, so a debrief's later turns can wait most of a minute. A longer wait is an hourly or
 * daily limit, which no debrief can sit out.
 */
export const RATE_LIMIT_WAIT = Object.freeze({
  /** The most a turn or a recap waits in all. */
  totalMs: 90_000,
  /** The wait when the provider doesn't say how long. */
  unknownMs: 20_000,
  /** Added to the provider's own figure, so the next request doesn't land just before it. */
  marginMs: 250,
});

/** A rate limit's wait before the next request, or null when it would pass the total. */
export function rateLimitDelay(retryAfterMs: number | undefined, waitedMs: number): number | null {
  const delay = (retryAfterMs ?? RATE_LIMIT_WAIT.unknownMs) + RATE_LIMIT_WAIT.marginMs;
  return waitedMs + delay <= RATE_LIMIT_WAIT.totalMs ? delay : null;
}

export interface RetryInput {
  /** Extractions made so far, this failed one included. */
  readonly attempt: number;
  readonly failure: {
    readonly code: ExtractionFailure;
    readonly retryable: boolean;
    readonly retryAfterMs?: number;
  };
  /** Time since the turn started. */
  readonly elapsedMs: number;
  /** A number in [0, 1), for jitter. */
  readonly random: number;
}

/**
 * How long to wait before the next extraction, or null to stop. A provider's `Retry-After` is
 * used as given; otherwise the wait is exponential with equal jitter (half fixed, half random),
 * so retries from many sessions don't line up. A wait that would end past the deadline means
 * stop: the caller reports the failure instead of starting a call it can't finish.
 */
export function nextRetryDelay(policy: RetryPolicy, input: RetryInput): number | null {
  if (!input.failure.retryable || input.attempt >= policy.maxAttempts) return null;
  let delay = input.failure.retryAfterMs;
  if (delay === undefined) {
    const cap = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (input.attempt - 1));
    delay = Math.round(cap / 2 + (cap / 2) * input.random);
  }
  return input.elapsedMs + delay < policy.deadlineMs ? delay : null;
}

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * A run's rejections as the turn counts them: each run numbers its own calls from 1, and
 * `callsBefore` calls came before it. At most `MAX_MODEL_REJECTIONS` are kept, the first ones.
 */
export function withRejections(
  kept: readonly ModelRejection[],
  run: readonly ModelRejection[] | undefined,
  callsBefore: number,
): readonly ModelRejection[] {
  if (!run || run.length === 0) return kept;
  return [
    ...kept,
    ...run.map((rejection) => ({ ...rejection, attempt: rejection.attempt + callsBefore })),
  ].slice(0, MAX_MODEL_REJECTIONS);
}
