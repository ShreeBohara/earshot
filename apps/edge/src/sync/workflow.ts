// SyncWorkflow (Phase 6 spec §4.5, decisions 1, 5 to 7, 15; docs/adr/0040): one instance per job
// attempt, `sync-<jobId>-<attempt>`, with params `{ jobId, workspaceId, attempt }` and nothing else.
// It runs the outbox's orchestration (`runSyncJob` in `@earshot/crm/outbox`), adapting Workflows'
// `step` to the outbox's step runner: each step's config (retries with a delay read from the error
// that failed the attempt, so a 429's `Retry-After` is honored; a 2-minute timeout per attempt of a
// step that calls a CRM), its attempt number, a fault that isn't retried thrown as Workflows'
// `NonRetryableError`, the window as a sleep for the time it has left, and a database pool per
// step, ended when the step ends.
import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
  type WorkflowStepConfig,
} from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import {
  isNonRetryable,
  parseSyncParams,
  runSyncJob,
  type StepConfig,
  type StepRunner,
  type SyncIO,
  type SyncParams,
  type SyncRunResult,
} from "@earshot/crm/outbox";
import { createLogger } from "../log";
import { edgeSyncIO, StepPools } from "./io";

/** Workflows' config for one of the outbox's steps. */
export function workflowConfig(config: StepConfig): WorkflowStepConfig {
  return {
    retries: {
      limit: config.retries.limit,
      delay: ({ ctx, error }: { ctx: { attempt: number }; error: Error }) =>
        config.retries.delayMs(ctx.attempt, error),
      backoff: "constant",
    },
    ...(config.timeoutMs === null ? {} : { timeout: config.timeoutMs }),
  };
}

type LooseStepDo = (
  name: string,
  config: WorkflowStepConfig,
  callback: (ctx: { attempt: number }) => Promise<unknown>,
) => Promise<unknown>;

/**
 * Workflows' `step` as the outbox's step runner. `onStepEnd` runs as each attempt of a step ends,
 * where the Workflow ends the step's database pool.
 */
export function workflowSteps(
  step: WorkflowStep,
  onStepEnd: () => Promise<void> = async () => {},
): StepRunner {
  // `step` can be an RPC stub, whose methods can't be bound: call it as a method, loosely typed
  // (Workflows' types want each step's result to be serializable, which the outbox's are).
  const loose = step as unknown as { do: LooseStepDo };
  return {
    async do<T>(name: string, config: StepConfig, fn: (ctx: { attempt: number }) => Promise<T>) {
      return (await loose.do(name, workflowConfig(config), async (ctx) => {
        try {
          return await fn({ attempt: ctx.attempt });
        } catch (error) {
          if (isNonRetryable(error) && error instanceof Error) {
            // Workflows know the error by its name, so it keeps the default one; the fault rides
            // in the message.
            throw new NonRetryableError(error.message);
          }
          throw error;
        } finally {
          await onStepEnd();
        }
      })) as T;
    },
    // Workflows' `sleepUntil` refuses a time already past, even when it replays a sleep that
    // finished (so a run woken after the window would fail), while `sleep` finds a finished sleep
    // kept by its name first: the window sleeps for the time it has left.
    sleepUntil: (name, at) => step.sleep(name, Math.max(1, at.getTime() - Date.now())),
  };
}

/**
 * The Workflow: params checked again (exactly a job, its workspace, and an attempt), then the
 * job's run. `io` is the seam the workerd tests replace, with the outbox's world in memory.
 */
export class SyncWorkflowRuntime extends WorkflowEntrypoint<Env, SyncParams> {
  /** The world a run's steps reach, and what to do as each step ends. */
  protected world(): { readonly io: SyncIO; readonly endStep: () => Promise<void> } | null {
    const url = this.env.DATABASE_URL?.trim();
    if (!url) return null;
    const pools = new StepPools(url);
    return { io: edgeSyncIO(this.env, () => pools.db()), endStep: () => pools.end() };
  }

  override async run(
    event: Readonly<WorkflowEvent<SyncParams>>,
    step: WorkflowStep,
  ): Promise<SyncRunResult> {
    const params = parseSyncParams(event.payload);
    const log = createLogger();
    if (params === null) {
      log.error("sync refused its params");
      return { outcome: "skipped", reason: "bad_params" };
    }
    const world = this.world();
    if (world === null) {
      log.warn("sync skipped", { reason: "no_database_url" });
      return { outcome: "skipped", reason: "no_database_url" };
    }
    const result = await runSyncJob(params, workflowSteps(step, world.endStep), world.io);
    log.info("sync ended", {
      outcome: result.outcome,
      reason: result.reason,
      attempt: params.attempt,
    });
    return result;
  }
}

/** The production Workflow, with Postgres and the edge Worker's bindings. */
export class SyncWorkflow extends SyncWorkflowRuntime {}
