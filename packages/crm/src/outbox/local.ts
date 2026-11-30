// A step runner in process (Phase 6 WP3; docs/adr/0040), for the web app's development runner: under
// zero-setup `next dev`, Postgres is PGlite inside the web app's process, which the edge Worker's
// Workflows can't reach, so the web app runs each job itself after the commit that made it. Real
// timers for the window, Workflows' step semantics within the process (a finished step isn't run
// again, a non-retryable fault fails at once), and a small retry budget with short waits, so a
// fault in development shows in seconds. An instance id runs once per process, as Workflows run an
// id once. Not for production: a process that stops loses its jobs' progress (the sweep doesn't run
// in development).

import { instanceId } from "./dispatch";
import type { SyncIO, SyncParams, SyncRunResult } from "./io";
import { runSyncJob } from "./run";
import { isNonRetryable, type StepConfig, type StepRunner } from "./steps";

export interface LocalStepOptions {
  /** The most retries a step gets, whatever its config says (default 2). */
  readonly maxRetries?: number;
  /** The longest wait before a retry (default 1 s). */
  readonly maxDelayMs?: number;
  /** Waits; `setTimeout` by default. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** The clock the window is measured on. */
  readonly now?: () => number;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Workflows' step semantics in process, with a small retry budget. */
export function localSteps(options: LocalStepOptions = {}): StepRunner {
  const maxRetries = options.maxRetries ?? 2;
  const maxDelayMs = options.maxDelayMs ?? 1_000;
  const sleep = options.sleep ?? realSleep;
  const now = options.now ?? Date.now;
  const kept = new Map<string, unknown>();
  return {
    async do<T>(name: string, config: StepConfig, fn: (ctx: { attempt: number }) => Promise<T>) {
      if (kept.has(name)) return kept.get(name) as T;
      const limit = Math.min(config.retries.limit, maxRetries);
      for (let attempt = 1; ; attempt++) {
        try {
          const value = await fn({ attempt });
          kept.set(name, value);
          return value;
        } catch (error) {
          if (isNonRetryable(error) || attempt > limit) throw error;
          const failed = error instanceof Error ? error : new Error(String(error));
          await sleep(Math.min(maxDelayMs, config.retries.delayMs(attempt, failed)));
        }
      }
    },
    async sleepUntil(_name: string, at: Date) {
      const wait = at.getTime() - now();
      if (wait > 0) await sleep(wait);
    },
  };
}

/** Runs jobs in process, each instance id once while the process lives. */
export class LocalSyncRunner {
  readonly #io: SyncIO;
  readonly #options: LocalStepOptions;
  readonly #started = new Map<string, Promise<SyncRunResult>>();

  constructor(io: SyncIO, options: LocalStepOptions = {}) {
    this.#io = io;
    this.#options = options;
  }

  /** Starts each job's run (an id started before isn't started again), and answers their results. */
  run(jobs: readonly SyncParams[]): Promise<SyncRunResult[]> {
    return Promise.all(
      jobs.map((job) => {
        const id = instanceId(job);
        let running = this.#started.get(id);
        if (running === undefined) {
          running = runSyncJob(job, localSteps(this.#options), this.#io).catch(
            (): SyncRunResult => ({ outcome: "failed", reason: "unknown" }),
          );
          this.#started.set(id, running);
        }
        return running;
      }),
    );
  }
}
