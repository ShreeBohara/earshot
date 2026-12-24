// WatchDO (docs/adr/0075): the one object (`idFromName("watch")`) that knows which workspaces are in
// use, and wakes itself to look for their lost jobs and their CRMs' changes. When it wakes and when
// it stops is `@earshot/crm/outbox`'s rule (its watch.ts); this keeps the state, an id and a time
// for each workspace, and the alarm. With nobody there it has no alarm, and costs nothing.
import { DurableObject } from "cloudflare:workers";
import {
  markActive,
  runWatch,
  type WatchCheck,
  type Watched,
  type WatchStore,
} from "@earshot/crm/outbox";
import { createLogger, errorName } from "../log";
import { checkWorkspaces } from "./check";
import { onPool } from "./io";

export interface WatchDeps {
  /** One look at the watched workspaces; answers the ones with nothing left to follow up. */
  readonly check: WatchCheck;
  readonly now?: () => number;
}

/** The watch's object: see the top of this file. */
export class WatchRuntime extends DurableObject<Env> {
  readonly #deps: WatchDeps;
  readonly #now: () => number;
  readonly #store: WatchStore;

  constructor(ctx: DurableObjectState, env: Env, deps: WatchDeps) {
    super(ctx, env);
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    const { storage } = ctx;
    this.#store = {
      read: async () => (await storage.get<Watched>("watched")) ?? {},
      next: () => storage.getAlarm(),
      write: async (watched, next) => {
        // Nothing is awaited between the two, so they're stored together or not at all.
        const state = storage.put("watched", watched);
        await Promise.all([state, next === null ? storage.deleteAlarm() : storage.setAlarm(next)]);
      },
    };
  }

  /** Somebody is using a workspace: a signed-in request, or a seal that made it jobs. */
  async active(workspaceId: string): Promise<void> {
    await markActive(this.#store, workspaceId, this.#now());
  }

  override async alarm(): Promise<void> {
    const check: WatchCheck = async (workspaceIds) => {
      try {
        return await this.#deps.check(workspaceIds);
      } catch (error) {
        // Nothing counts as settled, so the next check looks again.
        createLogger().error("watch check failed", { cause: errorName(error) });
        return new Set();
      }
    };
    await runWatch(this.#store, check, this.#now);
  }
}

/** The production object: its checks run on Postgres and the workspaces' CRMs. */
export class WatchDO extends WatchRuntime {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, {
      check: async (workspaceIds) =>
        (await onPool(env, (deps) => checkWorkspaces(workspaceIds, deps))) ?? new Set(workspaceIds),
    });
  }
}
