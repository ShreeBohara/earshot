// The step runner the outbox's orchestration is written against (Phase 6 spec §4.5; docs/adr/0040),
// with Cloudflare Workflows' semantics, so three runners can run the same code: `SyncWorkflow` in
// the edge Worker (adapting Workflows' `step`), the engine simulator in `@earshot/crm/testing`
// (deterministic by seed, on a fake clock), and the web app's development runner (real timers).
//
// - `do(name, config, fn)`: a step. A step that finished is never run again: its result is kept by
//   name, and a restarted job gets it back. A step that throws is retried by its config, unless it
//   throws a fault that isn't retried, which fails it at once. A step whose retries ran out throws
//   its last error out of `do`, where the job's own code catches it.
// - `sleepUntil(name, at)`: waits, costing no step.
//
// Faults cross the step boundary as an error's message (`SyncStepError`): Workflows keep a failed
// step's error by its name and message only, so whatever the job needs to know about a failure
// (its kind, the CRM's code, the field, the record a duplicate names) is encoded there, ids and
// codes only, never a CRM's message or a value.
import type { ExternalRef, SyncErrorKind } from "@earshot/core";
import { CrmError } from "../errors";

/** What a step's function knows about itself: which attempt this is, from 1. */
export interface StepContext {
  readonly attempt: number;
}

/** How a step retries: at most `limit` more attempts, each after `delayMs` of the failed one. */
export interface StepRetries {
  readonly limit: number;
  /** The wait after attempt `attempt` failed with `error`, in ms. */
  readonly delayMs: (attempt: number, error: Error) => number;
}

/** A step's retries, and how long each attempt may take before it times out. */
export interface StepConfig {
  readonly retries: StepRetries;
  /** Null for the runner's default (Workflows: 10 minutes). */
  readonly timeoutMs: number | null;
}

/** Workflows' `step`, as the outbox uses it. */
export interface StepRunner {
  do<T>(name: string, config: StepConfig, fn: (ctx: StepContext) => Promise<T>): Promise<T>;
  sleepUntil(name: string, at: Date): Promise<void>;
}

/** How often a kind is retried before the job fails (§4.2's table; targets). */
export const RETRY_LIMITS = {
  /** 429s, honoring `Retry-After` (HubSpot sends none: 10 s, doubling). */
  rate_limited: 8,
  /** 5xx, network errors, timeouts: Workflows' defaults, 5 times from 10 s, exponential. */
  transient: 5,
} as const;

/** The first wait before a retry, and the longest. */
const FIRST_DELAY_MS = 10_000;
const MAX_DELAY_MS = 10 * 60_000;

/** Exponential from 10 s: 10, 20, 40, 80, 160 s, … at most 10 minutes. */
export function backoffMs(attempt: number): number {
  return Math.min(MAX_DELAY_MS, FIRST_DELAY_MS * 2 ** Math.max(0, attempt - 1));
}

/**
 * Why a step stopped, as it crosses the step boundary: a call to retry (with the CRM's advice), a
 * failure that ends the job, or a conflict that reopens its card.
 */
export type StepFault =
  | {
      readonly kind: "retry";
      readonly error: "rate_limited" | "transient";
      readonly retryAfterMs: number | null;
    }
  | {
      readonly kind: "fail";
      readonly error: SyncErrorKind;
      readonly code: string | null;
      readonly field: string | null;
    }
  | {
      readonly kind: "conflict";
      readonly cause: "gone" | "duplicate";
      readonly existing: ExternalRef | null;
    };

const FAULT_PREFIX = "earshot.sync.fault:";
const CODE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const FIELD = /^[a-z][A-Za-z0-9]{0,63}$/;

/**
 * A step's fault, carried in its message as JSON after a fixed prefix, so it survives a runner that
 * keeps only an error's name and message. `retryable` is whether the step should run again: a
 * runner fails a step at once on one that isn't (Workflows' `NonRetryableError`).
 */
export class SyncStepError extends Error {
  readonly fault: StepFault;
  readonly retryable: boolean;

  constructor(fault: StepFault) {
    super(`${FAULT_PREFIX}${JSON.stringify(fault)}`);
    this.name = fault.kind === "retry" ? "SyncRetry" : "SyncStop";
    this.fault = fault;
    this.retryable = fault.kind === "retry";
  }
}

/** True for an error a runner must not retry. */
export function isNonRetryable(error: unknown): boolean {
  return error instanceof SyncStepError && !error.retryable;
}

/** The fault an error carries, whichever runner rebuilt it; null for anything else. */
export function faultOf(error: unknown): StepFault | null {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const at = message.indexOf(FAULT_PREFIX);
  const end = message.lastIndexOf("}");
  if (at < 0 || end < at) return null;
  try {
    // A runner may wrap the message (Workflows: `Step threw a NonRetryableError with message "…"`).
    const fault = JSON.parse(message.slice(at + FAULT_PREFIX.length, end + 1)) as StepFault;
    return isFault(fault) ? fault : null;
  } catch {
    return null;
  }
}

function isFault(value: unknown): value is StepFault {
  if (typeof value !== "object" || value === null) return false;
  const fault = value as Record<string, unknown>;
  switch (fault.kind) {
    case "retry":
      return (
        (fault.error === "rate_limited" || fault.error === "transient") &&
        (fault.retryAfterMs === null || typeof fault.retryAfterMs === "number")
      );
    case "fail":
      return (
        typeof fault.error === "string" &&
        (fault.code === null || (typeof fault.code === "string" && CODE.test(fault.code))) &&
        (fault.field === null || (typeof fault.field === "string" && FIELD.test(fault.field)))
      );
    case "conflict":
      return fault.cause === "gone" || fault.cause === "duplicate";
    default:
      return false;
  }
}

/** A fault that fails the job, with a code and a field only when they're shaped like one. */
export function failure(
  error: SyncErrorKind,
  code: string | null = null,
  field: string | null = null,
): SyncStepError {
  return new SyncStepError({
    kind: "fail",
    error,
    code: code !== null && CODE.test(code) ? code : null,
    field: field !== null && FIELD.test(field) ? field : null,
  });
}

/**
 * What a step does with an error from a CRM call, on its `attempt`: retry a 429 up to 8 times and
 * a transient failure up to 5 (both as `retry` faults, so the runner waits and runs the step
 * again); after that, or for any kind that isn't retried, fail the job; and turn a missing target
 * or a taken unique value into a conflict. An error that isn't a `CrmError` (a database that
 * didn't answer, or a bug) is retried as transient, then fails the job as `unknown`.
 */
export function stepFault(error: unknown, attempt: number): SyncStepError {
  if (error instanceof SyncStepError) return error;
  if (!(error instanceof CrmError)) {
    return attempt <= RETRY_LIMITS.transient
      ? new SyncStepError({ kind: "retry", error: "transient", retryAfterMs: null })
      : failure("unknown");
  }
  switch (error.kind) {
    case "rate_limited":
    case "transient":
      return attempt <= RETRY_LIMITS[error.kind]
        ? new SyncStepError({ kind: "retry", error: error.kind, retryAfterMs: error.retryAfterMs })
        : failure(error.kind, error.code);
    case "not_found":
      return new SyncStepError({ kind: "conflict", cause: "gone", existing: null });
    case "duplicate":
      return new SyncStepError({ kind: "conflict", cause: "duplicate", existing: error.existing });
    default:
      return failure(error.kind, error.code, error.field);
  }
}

/**
 * The wait before the next attempt: a 429's `Retry-After` when it said one (at least 1 s), else
 * 10 s doubling; the same doubling for anything else.
 */
export function retryDelayMs(attempt: number, error: Error): number {
  const fault = faultOf(error);
  if (fault?.kind === "retry" && fault.error === "rate_limited" && fault.retryAfterMs !== null) {
    return Math.min(MAX_DELAY_MS, Math.max(1_000, fault.retryAfterMs));
  }
  return backoffMs(attempt);
}

/** A step that calls a CRM: a 2-minute timeout per attempt, and up to 8 retries (§4.5; targets). */
export const CRM_STEP: StepConfig = {
  retries: { limit: RETRY_LIMITS.rate_limited, delayMs: retryDelayMs },
  timeoutMs: 2 * 60_000,
};

/** A step that only reads or writes Postgres: Workflows' defaults, 5 retries from 10 s. */
export const DB_STEP: StepConfig = {
  retries: { limit: RETRY_LIMITS.transient, delayMs: (attempt) => backoffMs(attempt) },
  timeoutMs: null,
};

/**
 * The claim: like a database step, but it also waits out a missing audit signing key (failing
 * closed: the job stays `pending` meanwhile), for about 17 hours, 1 minute doubling, before the
 * job's instance gives up and the sweep fails the job, retryably.
 */
export const CLAIM_STEP: StepConfig = {
  retries: {
    limit: 10,
    delayMs: (attempt) => Math.min(8 * 60 * 60_000, 60_000 * 2 ** (attempt - 1)),
  },
  timeoutMs: null,
};

/**
 * The kind of failure an error that ran a step's retries out means, when it carries no fault of
 * its own: a timeout is `transient`, anything else `unknown`.
 */
export function unencodedFailure(error: unknown): StepFault {
  const text = error instanceof Error ? `${error.name} ${error.message}` : "";
  return /time[sd]?\s?out/i.test(text)
    ? { kind: "fail", error: "transient", code: "timeout", field: null }
    : { kind: "fail", error: "unknown", code: null, field: null };
}
