import {
  createPoolDb,
  crmAuthorization,
  type crmBearer,
  crmNeedsReauth,
  withTenant,
} from "@earshot/db";
import {
  approvedCrmOrigin,
  type CrmIdentity,
  crmMasterKey,
  grantResolvers,
} from "@earshot/keys/server";
import { isDevelopment } from "../config";
import type { ConnectionCall, CredentialSource } from "./connection-do";

function identity(call: ConnectionCall, origin: string, env: Env): CrmIdentity | null {
  if (
    !call.workspaceId ||
    !call.accountId ||
    call.apiBase !== origin ||
    approvedCrmOrigin(call.provider, origin, env, isDevelopment(env)) !== origin
  )
    return null;
  return {
    workspaceId: call.workspaceId,
    id: call.connectionId,
    provider: call.provider,
    accountId: call.accountId,
    apiBase: origin,
  };
}
export function databaseCredentials(env: Env): CredentialSource {
  async function run<T>(
    binding: CrmIdentity,
    work: (tx: Parameters<typeof crmBearer>[0]) => Promise<T>,
  ) {
    if (!env.DATABASE_URL) throw new Error("CRM connection storage unavailable");
    const db = createPoolDb(env.DATABASE_URL);
    try {
      return await withTenant(
        db,
        { workspaceId: binding.workspaceId, userId: "earshot:crm-worker" },
        work,
      );
    } finally {
      await db.$client.end();
    }
  }
  return {
    authoritative: true,
    async authorize(call, origin) {
      const binding = identity(call, origin, env);
      if (!binding) return "invalid_binding";
      const master = await crmMasterKey(env);
      if (!master) throw new Error("CRM credential storage unavailable");
      const now = new Date(),
        resolvers = grantResolvers(env, (r) => fetch(r), now);
      const auth = await run(binding, (tx) =>
        crmAuthorization(
          tx,
          {
            ...binding,
            writer: call.privateGrant?.ownerId,
            actor: call.privateGrant?.actorId,
            configuredAt: call.configuredAt,
          },
          master,
          now,
          resolvers.refresh,
          call.kind === "write" ? resolvers.validate : undefined,
        ),
      );
      return auth
        ? { header: "authorization", value: `Bearer ${auth.key}`, revision: auth.revision }
        : "invalid_binding";
    },
    async refused(call, origin, revision) {
      const binding = identity(call, origin, env);
      if (binding) await run(binding, (tx) => crmNeedsReauth(tx, binding, revision));
    },
  };
}
