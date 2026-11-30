import { createPoolDb, crmBearer, crmNeedsReauth, withTenant } from "@earshot/db";
import { type CrmIdentity, crmMasterKey, twentyOrigin } from "@earshot/keys/server";
import { isDevelopment } from "../config";
import type { ConnectionCall, CredentialSource } from "./connection-do";

function identity(call: ConnectionCall, origin: string, env: Env): CrmIdentity | null {
  if (
    call.provider !== "twenty" ||
    !call.workspaceId ||
    !call.accountId ||
    call.apiBase !== origin ||
    twentyOrigin(origin, env, isDevelopment(env)) !== origin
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
    readOnly: boolean,
  ) {
    if (!env.DATABASE_URL) throw new Error("CRM connection storage unavailable");
    const db = createPoolDb(env.DATABASE_URL);
    try {
      return await withTenant(
        db,
        { workspaceId: binding.workspaceId, userId: "earshot:crm-worker" },
        work,
        readOnly ? "read only" : undefined,
      );
    } finally {
      await db.$client.end();
    }
  }
  return {
    async authorize(call, origin) {
      const binding = identity(call, origin, env);
      if (!binding) return "invalid_binding";
      const master = await crmMasterKey(env);
      if (!master) throw new Error("CRM credential storage unavailable");
      const key = await run(binding, (tx) => crmBearer(tx, binding, master), true);
      return key ? { header: "authorization", value: `Bearer ${key}` } : "invalid_binding";
    },
    async refused(call, origin) {
      const binding = identity(call, origin, env);
      if (binding) await run(binding, (tx) => crmNeedsReauth(tx, binding), false);
    },
  };
}
