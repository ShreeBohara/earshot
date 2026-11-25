// The engine simulator (Phase 6 spec WP3, §6's G2a; docs/adr/0040): Cloudflare Workflows'
// semantics in memory, deterministic by seed, so the outbox's orchestration (`runSyncJob`) runs
// here exactly as `SyncWorkflow` runs it in the edge Worker, under every fault the chaos test
// injects. Worker-safe: no Node APIs and no Vitest.
//
// - **Instances** by id: a second `create` with an id that exists is refused (`exists`), as
//   Workflows refuse it within their retention.
// - **Steps:** a finished step's result is kept by name, and a restarted run gets it back without
//   running it; a failed step's error is kept too. A step that throws is retried by its config,
//   after its delay on the fake clock, with its attempt number; a non-retryable error fails it at
//   once; when retries run out, `do` throws an error with the last one's name and message.
// - **Faults by seed:** an instance restarts at a step's boundary (before an attempt, or after its
//   function ran and before its result was kept, so the step runs again), and an attempt times
//   out after its function ran (its effects may have landed).
// - **Sleeps** and retry delays wait on the fake clock, which jumps to the next wake-up when
//   nothing else can run.
// - **Scheduling:** every run, and every other task (a sweep, an undo), runs alone until it parks
//   (at a step boundary, before a database transaction, before a CRM call), and the next to run is
//   drawn from the seed among those ready. So a schedule replays exactly, and jobs interleave
//   only where a real deployment could.
import type { SyncIO } from "../outbox/io";
import { isNonRetryable, type StepConfig, type StepRunner } from "../outbox/steps";
import { seeded } from "./faults";

/** Each fault's chance, per opportunity. */
export interface EngineFaults {
  /** An instance restarts at a step's boundary. */
  readonly restart?: number;
  /** An attempt times out after its function ran. */
  readonly timeout?: number;
}

export interface EngineOptions {
  readonly seed: number;
  /** Where the fake clock starts. */
  readonly start?: Date;
  readonly faults?: EngineFaults;
  /** The most restarts one instance takes (default 20), so every run ends. */
  readonly maxRestarts?: number;
}

/** An instance's status, as `WorkflowInstance.status()` reports it (the subset the engine has). */
export type EngineStatus = "queued" | "running" | "waiting" | "complete" | "errored";

type StepRecord =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly name: string; readonly message: string };

interface Instance<P> {
  readonly id: string;
  readonly params: P;
  status: EngineStatus;
  output: unknown;
  error: { name: string; message: string } | null;
  readonly results: Map<string, StepRecord>;
  readonly slept: Set<string>;
  generation: number;
  restarts: number;
}

interface Task {
  readonly name: string;
  readonly body: () => Promise<void>;
  started: boolean;
  done: boolean;
  dead: boolean;
  /** When it may run next; null while it runs. */
  readyAt: number | null;
  wake: (() => void) | null;
  error: unknown;
}

/** A step's error as Workflows rebuild it: its name and message. */
function rebuilt(record: { readonly name: string; readonly message: string }): Error {
  const error = new Error(record.message);
  error.name = record.name;
  return error;
}

function clone<T>(value: T): T {
  return value === undefined ? value : (structuredClone(value) as T);
}

/** Workflows, in memory: see the top of this file. */
export class WorkflowEngine<P> {
  readonly #run: (params: P, step: StepRunner) => Promise<unknown>;
  readonly #random: () => number;
  readonly #faults: EngineFaults;
  readonly #maxRestarts: number;
  readonly #instances = new Map<string, Instance<P>>();
  readonly #tasks: Task[] = [];
  /** The instance run each task is, and whether it's inside a step's function. */
  readonly #runs = new WeakMap<
    Task,
    { instance: Instance<P>; generation: number; inStep: boolean }
  >();
  #clock: number;
  #current: Task | null = null;
  #yielded: (() => void) | null = null;
  /** Every fault the engine injected, for a failing run's report. */
  readonly injected = { restarts: 0, timeouts: 0, duplicates: 0 };

  constructor(run: (params: P, step: StepRunner) => Promise<unknown>, options: EngineOptions) {
    this.#run = run;
    this.#random = seeded(options.seed);
    this.#faults = options.faults ?? {};
    this.#maxRestarts = options.maxRestarts ?? 20;
    this.#clock = (options.start ?? new Date("2026-11-25T12:00:00.000Z")).getTime();
  }

  /** The fake clock. */
  now(): Date {
    return new Date(this.#clock);
  }

  /** A draw from the seed, for a test's own choices in a run. */
  random(): number {
    return this.#random();
  }

  /** Starts an instance, or refuses an id that exists (`createBatch`'s 10405). */
  create(id: string, params: P): "created" | "exists" {
    if (this.#instances.has(id)) {
      this.injected.duplicates += 1;
      return "exists";
    }
    const instance: Instance<P> = {
      id,
      params: clone(params),
      status: "queued",
      output: undefined,
      error: null,
      results: new Map(),
      slept: new Set(),
      generation: 0,
      restarts: 0,
    };
    this.#instances.set(id, instance);
    this.#startRun(instance);
    return "created";
  }

  /** An instance's status, or `missing` when there's none (never made, or vanished). */
  status(id: string): EngineStatus | "missing" {
    return this.#instances.get(id)?.status ?? "missing";
  }

  /** An instance's output once it completed, or its error once it errored. */
  result(
    id: string,
  ): { readonly output: unknown; readonly error: { name: string; message: string } | null } | null {
    const instance = this.#instances.get(id);
    return instance ? { output: instance.output, error: instance.error } : null;
  }

  /** Every step result an instance kept, by name: what Workflows store for days. */
  stepResults(id: string): ReadonlyMap<string, StepRecord> {
    return this.#instances.get(id)?.results ?? new Map();
  }

  /** Every instance's id. */
  instanceIds(): readonly string[] {
    return [...this.#instances.keys()];
  }

  /** Forgets an instance as if its retention ran out (the sweep then finds it missing). */
  vanish(id: string): void {
    const instance = this.#instances.get(id);
    if (!instance) return;
    instance.generation += 1;
    this.#instances.delete(id);
  }

  /** Adds a task that runs among the instances: a sweep, an undo, a dispatch. */
  spawn(name: string, body: () => Promise<void>, delayMs = 0): void {
    this.#spawn(name, body, delayMs);
  }

  #spawn(name: string, body: () => Promise<void>, delayMs = 0): Task {
    const task: Task = {
      name,
      body,
      started: false,
      done: false,
      dead: false,
      readyAt: this.#clock + delayMs,
      wake: null,
      error: null,
    };
    this.#tasks.push(task);
    return task;
  }

  /**
   * A scheduling point: the running task stops here until it's drawn again (no sooner than `at`).
   * Outside a task (a test's setup) it does nothing. Inside a step's function (where the world
   * parks, before a transaction or a CRM call), the seed may restart the instance here: mid-step.
   */
  async park(at?: number): Promise<void> {
    const task = this.#current;
    if (task === null) return;
    task.readyAt = Math.max(at ?? this.#clock, this.#clock);
    await new Promise<void>((resolve) => {
      task.wake = resolve;
      this.#yield();
    });
    const run = this.#runs.get(task);
    if (run?.inStep && at === undefined) await this.#maybeRestart(run.instance, run.generation);
  }

  /** Waits `ms` on the fake clock, in a task. */
  sleep(ms: number): Promise<void> {
    return this.park(this.#clock + ms);
  }

  /** Runs every task until none is left, moving the clock to each wake-up. Rethrows a task's error. */
  async runUntilIdle(options: { readonly until?: number } = {}): Promise<void> {
    for (;;) {
      const live = this.#tasks.filter((task) => !task.done && !task.dead);
      if (live.length === 0) return;
      const ready = live.filter((task) => task.readyAt !== null && task.readyAt <= this.#clock);
      if (ready.length === 0) {
        const next = Math.min(...live.map((task) => task.readyAt ?? Number.POSITIVE_INFINITY));
        if (!Number.isFinite(next)) throw new Error("the engine is stuck: no task can run");
        if (options.until !== undefined && next > options.until) return;
        this.#clock = next;
        continue;
      }
      const task = ready[Math.floor(this.#random() * ready.length)] as Task;
      await this.#resume(task);
      if (task.done && task.error !== null) {
        const error = task.error;
        task.error = null;
        throw error;
      }
    }
  }

  #yield(): void {
    const yielded = this.#yielded;
    this.#yielded = null;
    yielded?.();
  }

  #resume(task: Task): Promise<void> {
    task.readyAt = null;
    this.#current = task;
    return new Promise<void>((resolve) => {
      this.#yielded = () => {
        this.#current = null;
        resolve();
      };
      if (!task.started) {
        task.started = true;
        task.body().then(
          () => {
            task.done = true;
            this.#yield();
          },
          (error: unknown) => {
            task.done = true;
            task.error = error;
            this.#yield();
          },
        );
      } else {
        const wake = task.wake;
        task.wake = null;
        wake?.();
      }
    });
  }

  /** Ends the running task for good (an evicted run): it never resumes. */
  #die(): Promise<never> {
    const task = this.#current;
    if (task) task.dead = true;
    this.#yield();
    return new Promise<never>(() => {});
  }

  #startRun(instance: Instance<P>): void {
    const generation = ++instance.generation;
    const task = this.#spawn(`${instance.id}#${generation}`, async () => {
      if (instance.generation !== generation) return;
      instance.status = "running";
      try {
        const output = await this.#run(clone(instance.params), this.#steps(instance, generation));
        if (instance.generation === generation) {
          instance.status = "complete";
          instance.output = clone(output);
        }
      } catch (error) {
        if (instance.generation === generation) {
          instance.status = "errored";
          instance.error = {
            name: error instanceof Error ? error.name : "Error",
            message: error instanceof Error ? error.message : String(error),
          };
        }
      }
    });
    this.#runs.set(task, { instance, generation, inStep: false });
  }

  /** Parks at a step's boundary, where the seed may restart the instance (this run then ends). */
  async #boundary(instance: Instance<P>, generation: number): Promise<void> {
    const task = this.#current;
    const run = task ? this.#runs.get(task) : undefined;
    if (run) run.inStep = false;
    await this.park();
    await this.#maybeRestart(instance, generation);
  }

  /** Ends this run if its instance moved on, or, by the seed, restarts the instance. */
  async #maybeRestart(instance: Instance<P>, generation: number): Promise<void> {
    if (instance.generation !== generation || !this.#instances.has(instance.id)) {
      await this.#die();
    }
    const chance = this.#faults.restart ?? 0;
    if (chance > 0 && instance.restarts < this.#maxRestarts && this.#random() < chance) {
      instance.restarts += 1;
      this.injected.restarts += 1;
      this.#startRun(instance);
      await this.#die();
    }
  }

  #steps(instance: Instance<P>, generation: number): StepRunner {
    return {
      do: async <T>(
        name: string,
        config: StepConfig,
        fn: (ctx: { attempt: number }) => Promise<T>,
      ) => {
        const kept = instance.results.get(name);
        if (kept) {
          if (kept.ok) return clone(kept.value) as T;
          throw rebuilt(kept);
        }
        for (let attempt = 1; ; attempt++) {
          await this.#boundary(instance, generation);
          let value: T | undefined;
          let error: unknown;
          let threw = false;
          const run = this.#current ? this.#runs.get(this.#current) : undefined;
          if (run) run.inStep = true;
          try {
            value = await fn({ attempt });
          } catch (caught) {
            threw = true;
            error = caught;
          }
          await this.#boundary(instance, generation);
          if (!threw && this.#random() < (this.#faults.timeout ?? 0)) {
            this.injected.timeouts += 1;
            threw = true;
            error = Object.assign(new Error(`step "${name}" timed out`), {
              name: "WorkflowTimeoutError",
            });
          }
          if (!threw) {
            instance.results.set(name, { ok: true, value: clone(value) });
            return clone(value) as T;
          }
          const failure = {
            name: error instanceof Error ? error.name : "Error",
            message: error instanceof Error ? error.message : String(error),
          };
          if (isNonRetryable(error) || attempt > config.retries.limit) {
            instance.results.set(name, { ok: false, ...failure });
            throw rebuilt(failure);
          }
          const delay = config.retries.delayMs(attempt, rebuilt(failure));
          instance.status = "waiting";
          await this.park(this.#clock + delay);
          instance.status = "running";
        }
      },
      sleepUntil: async (name: string, at: Date) => {
        if (instance.slept.has(name)) return;
        if (at.getTime() > this.#clock) {
          instance.status = "waiting";
          await this.park(at.getTime());
          if (instance.generation !== generation) await this.#die();
          instance.status = "running";
        }
        instance.slept.add(name);
      },
    };
  }
}

/**
 * A `SyncIO` whose transactions and CRM calls park first, so the engine's schedule interleaves
 * jobs where a real deployment could (between transactions, and around CRM calls), never inside a
 * transaction. For an IO that doesn't park on its own, such as Postgres's.
 */
export function parkedIO(io: SyncIO, park: () => Promise<void>): SyncIO {
  return {
    withTenant: async (tenant, fn) => {
      await park();
      return io.withTenant(tenant, fn);
    },
    read: async (workspaceId, fn) => {
      await park();
      return io.read(workspaceId, fn);
    },
    adapter: (provider) => io.adapter(provider),
    connect: (connection) => {
      const context = io.connect(connection);
      return {
        connection: context.connection,
        fetch: async (request, cost) => {
          await park();
          return context.fetch(request, cost);
        },
      };
    },
    signer: () => io.signer(),
    now: () => io.now(),
    newId: () => io.newId(),
  };
}
