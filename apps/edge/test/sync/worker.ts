// The sync project's Worker entry (Phase 6 WP3): the real Worker, SessionDO, SyncWorkflow,
// ConnectionDO, and WatchDO, with three test seams, since workerd's tests reach no Postgres and no
// CRM.
//
// - The Workflow's world is the outbox's world in memory (`MemorySyncWorld`), which a test sets in
//   `testSync.world` before it starts an instance: the same orchestration and rules as Postgres's.
// - ConnectionDO's credential comes from `testSync.credential` (a canary token built at runtime),
//   and its calls go to `testSync.crm`, a MemoryCrm, instead of the network.
// - WatchDO's checks are `testSync.check`, on the clock `testSync.now`.
import type { SyncIO, WatchCheck } from "@earshot/crm/outbox";
import type { MemoryCrm } from "@earshot/crm/testing";
import { ConnectionRuntime } from "../../src/sync/connection-do";
import { WatchRuntime } from "../../src/sync/watch-do";
import { SyncWorkflowRuntime } from "../../src/sync/workflow";

export { default, SessionDO } from "../../src/index";

/** What a test sets for the Workflow and the objects in this isolate. */
export const testSync: {
  world: SyncIO | null;
  crm: MemoryCrm | null;
  credential: string | null;
  check: WatchCheck;
  now: () => number;
} = {
  world: null,
  crm: null,
  credential: null,
  check: async (workspaceIds) => new Set(workspaceIds),
  now: Date.now,
};

export class SyncWorkflow extends SyncWorkflowRuntime {
  protected override world() {
    const io = testSync.world;
    return io === null ? super.world() : { io, endStep: async () => {} };
  }
}

export class ConnectionDO extends ConnectionRuntime {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, {
      credentials: {
        authorize: async () =>
          testSync.credential === null
            ? null
            : { header: "authorization", value: `Bearer ${testSync.credential}` },
      },
      fetch: (request) => {
        const crm = testSync.crm;
        if (crm === null) throw new Error("no test CRM");
        return crm.handle(request);
      },
      // Waits are real but short in tests; a test that needs none sets a generous limit.
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 50))),
    });
  }
}

export class WatchDO extends WatchRuntime {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, {
      check: (workspaceIds) => testSync.check(workspaceIds),
      now: () => testSync.now(),
    });
  }
}
