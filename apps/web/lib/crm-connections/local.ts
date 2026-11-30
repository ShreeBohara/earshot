import { type CrmContext, Limiter, PROVIDER_LIMITS, retryAfterMs } from "@earshot/crm";
import type { SyncConnection } from "@earshot/crm/outbox";
import { crmBearer, crmNeedsReauth, withTenant } from "@earshot/db";
import {
  type CrmEnvironment,
  crmMasterKey,
  fetchBoundCrm,
  twentyOrigin,
} from "@earshot/keys/server";
import type { AppDb } from "../db/types";
export interface LocalCrmOptions {
  db: AppDb;
  crmEnv?: () => CrmEnvironment;
  fetch?: (request: Request) => Promise<Response>;
}
const sharedLimits = new WeakMap<AppDb, Map<string, Limiter>>();
/** PGlite is process-local. Resolve the same encrypted row and destination as ConnectionDO on every call. */
export function localConnections(options: LocalCrmOptions) {
  const limits = sharedLimits.get(options.db) ?? new Map<string, Limiter>();
  sharedLimits.set(options.db, limits);
  return (connection: SyncConnection): CrmContext => ({
    connection: { id: connection.id, accountId: connection.accountId, apiBase: connection.apiBase },
    async fetch(request, cost) {
      const workspaceId = connection.workspaceId;
      const env = options.crmEnv?.() ?? {};
      if (
        connection.provider !== "twenty" ||
        !workspaceId ||
        twentyOrigin(connection.apiBase, env, true) !== connection.apiBase ||
        new URL(request.url).origin !== connection.apiBase
      )
        return new Response(null, { status: 403 });
      const limiter = limits.get(connection.id) ?? new Limiter(PROVIDER_LIMITS.twenty);
      limits.set(connection.id, limiter);
      await limiter.waitForTurn(
        cost.kind,
        Date.now,
        (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      );
      const master = await crmMasterKey(env);
      if (!master) return new Response(null, { status: 503 });
      const tenant = { userId: "earshot:crm-worker", workspaceId };
      const binding = { ...connection, workspaceId };
      const key = await withTenant(
        options.db,
        tenant,
        (tx) => crmBearer(tx, binding, master),
        "read only",
      );
      if (!key) return new Response(null, { status: 401 });
      const reply = await fetchBoundCrm(
        request,
        connection.apiBase,
        { header: "authorization", value: `Bearer ${key}` },
        options.fetch ?? fetch,
      );
      if (reply.status === 401)
        await withTenant(options.db, tenant, (tx) => crmNeedsReauth(tx, binding));
      if (reply.status === 429)
        limiter.pause(Date.now() + limiter.pauseFor(retryAfterMs(reply.headers, Date.now())));
      return reply;
    },
  });
}
