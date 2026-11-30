import { type CrmContext, Limiter, PROVIDER_LIMITS, retryAfterMs } from "@earshot/crm";
import type { SyncConnection } from "@earshot/crm/outbox";
import { crmAuthorization, crmNeedsReauth, withTenant } from "@earshot/db";
import {
  approvedCrmOrigin,
  type CrmEnvironment,
  crmMasterKey,
  fetchBoundCrm,
  grantResolvers,
  userGrantPermits,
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
        (connection.privateGrant && !userGrantPermits(request, cost.kind)) ||
        !workspaceId ||
        approvedCrmOrigin(connection.provider, connection.apiBase, env, true) !==
          connection.apiBase ||
        new URL(request.url).origin !== connection.apiBase
      )
        return new Response(null, { status: 403 });
      const limiter =
        limits.get(connection.id) ?? new Limiter(PROVIDER_LIMITS[connection.provider]);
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
      const now = new Date(),
        resolvers = grantResolvers(env, options.fetch ?? fetch, now);
      const authorization = await withTenant(options.db, tenant, (tx) =>
        crmAuthorization(
          tx,
          {
            ...binding,
            writer: connection.privateGrant?.ownerId,
            actor: connection.privateGrant?.actorId,
          },
          master,
          now,
          resolvers.refresh,
          cost.kind === "write" ? resolvers.validate : undefined,
        ),
      );
      if (!authorization) return new Response(null, { status: 401 });
      const reply = await fetchBoundCrm(
        request,
        connection.apiBase,
        { header: "authorization", value: `Bearer ${authorization.key}` },
        options.fetch ?? fetch,
      );
      if (reply.status === 401)
        await withTenant(options.db, tenant, (tx) =>
          crmNeedsReauth(tx, binding, authorization.revision),
        );
      if (reply.status === 429)
        limiter.pause(Date.now() + limiter.pauseFor(retryAfterMs(reply.headers, Date.now())));
      return reply;
    },
  });
}
