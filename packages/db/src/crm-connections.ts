import type { SyncConnection } from "@earshot/crm/outbox";
import {
  type AuditSigner,
  type CrmIdentity,
  crmKeyContext,
  openSecret,
  sealSecret,
} from "@earshot/keys/server";
import { and, asc, eq, inArray } from "drizzle-orm";
import { recordAudit, writeCheckpoint } from "./audit-chain";
import { crmConnections as c, workspaceMembers } from "./schema";
import type { ConnectionSource } from "./sync-store";
import { currentTenant } from "./tenant";
import { sealedOf } from "./vault";

type Tx = Parameters<ConnectionSource>[0];
const summaryColumns = {
  id: c.id,
  provider: c.provider,
  apiBase: c.apiBase,
  accountName: c.accountName,
  accountId: c.accountId,
  status: c.status,
  createdAt: c.createdAt,
};
type SummaryRow = Pick<typeof c.$inferSelect, keyof typeof summaryColumns>;
function summary(row: SummaryRow) {
  if (
    row.provider !== "twenty" ||
    !row.apiBase ||
    !row.accountId ||
    !row.accountName ||
    (row.status !== "active" && row.status !== "needs_reauth")
  )
    return null;
  return {
    id: row.id,
    provider: row.provider,
    apiBase: row.apiBase,
    accountId: row.accountId,
    accountName: row.accountName,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  } as const;
}
export async function listCrmConnections(tx: Tx) {
  await currentTenant(tx, "listCrmConnections");
  return (
    await tx
      .select(summaryColumns)
      .from(c)
      .where(inArray(c.status, ["active", "needs_reauth"]))
      .orderBy(asc(c.createdAt))
  ).flatMap((row) => summary(row) ?? []);
}
export const storedConnection: ConnectionSource = async (tx, id) => {
  const { workspaceId } = await currentTenant(tx, "storedConnection");
  const [row] = await tx
    .select({
      ...summaryColumns,
      cachedSchema: c.cachedSchema,
      fieldMapping: c.fieldMapping,
      updatedAt: c.updatedAt,
    })
    .from(c)
    .where(and(eq(c.id, id), eq(c.workspaceId, workspaceId)));
  if (
    !row?.apiBase ||
    !row.accountId ||
    !row.cachedSchema ||
    !row.fieldMapping ||
    row.provider !== "twenty" ||
    row.status === "disconnected"
  )
    return null;
  return {
    workspaceId,
    id: row.id,
    provider: row.provider,
    status: row.status,
    apiBase: row.apiBase,
    accountId: row.accountId,
    schema: row.cachedSchema,
    mapping: row.fieldMapping,
    configuredAt: row.updatedAt.toISOString(),
  };
};
export class ConnectionOwnerRequired extends Error {}
async function owner(tx: Tx) {
  const tenant = await currentTenant(tx, "manageCrmConnection");
  const [membership] = await tx
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, tenant.workspaceId),
        eq(workspaceMembers.userId, tenant.userId),
      ),
    );
  if (membership?.role !== "owner") throw new ConnectionOwnerRequired();
  return tenant;
}
type Audit = { signer: AuditSigner; method: string; signedInAt: string };
async function audit(tx: Tx, action: string, id: string, auth: Audit) {
  const { head } = await recordAudit(tx, [
    {
      action,
      subjectType: "crm_connection",
      subjectId: id,
      detail: {
        provider: "twenty",
        connectionId: id,
        method: auth.method,
        signedInAt: auth.signedInAt,
      },
    },
  ]);
  await writeCheckpoint(tx, auth.signer, head, "connection");
}
export async function saveCrmConnection(
  tx: Tx,
  connection: SyncConnection,
  accountName: string,
  apiKey: string,
  master: CryptoKey,
  auth: Audit,
) {
  const { workspaceId } = await owner(tx);
  const sealed = await sealSecret(master, apiKey, crmKeyContext({ ...connection, workspaceId }));
  const [row] = await tx
    .insert(c)
    .values({
      id: connection.id,
      workspaceId,
      provider: connection.provider,
      apiBase: connection.apiBase,
      accountId: connection.accountId,
      accountName,
      authType: "service_key",
      cachedSchema: connection.schema,
      fieldMapping: connection.mapping,
      ...sealed,
    })
    .onConflictDoNothing()
    .returning(summaryColumns);
  if (!row) return null;
  await audit(tx, "crm.connected", row.id, auth);
  return summary(row);
}
export async function disconnectCrmConnection(tx: Tx, id: string, auth: Audit) {
  const { workspaceId } = await owner(tx);
  const empty = new Uint8Array();
  const [row] = await tx
    .update(c)
    .set({
      status: "disconnected",
      ciphertext: empty,
      iv: empty,
      wrappedDek: empty,
      dekIv: empty,
      cachedSchema: null,
      fieldMapping: null,
    })
    .where(
      and(
        eq(c.workspaceId, workspaceId),
        eq(c.id, id),
        inArray(c.status, ["active", "needs_reauth"]),
      ),
    )
    .returning({ id: c.id });
  if (!row) return false;
  await audit(tx, "crm.disconnected", id, auth);
  return true;
}
function bound(identity: CrmIdentity) {
  return and(
    eq(c.workspaceId, identity.workspaceId),
    eq(c.id, identity.id),
    eq(c.provider, identity.provider),
    eq(c.apiBase, identity.apiBase),
    eq(c.accountId, identity.accountId),
    eq(c.status, "active"),
  );
}
export async function crmBearer(tx: Tx, identity: CrmIdentity, master: CryptoKey) {
  const { workspaceId } = await currentTenant(tx, "crmBearer");
  if (workspaceId !== identity.workspaceId) return null;
  const [row] = await tx
    .select({ ciphertext: c.ciphertext, iv: c.iv, wrappedDek: c.wrappedDek, dekIv: c.dekIv })
    .from(c)
    .where(bound(identity));
  if (!row) return null;
  return openSecret(master, sealedOf(row), crmKeyContext(identity));
}
export async function crmNeedsReauth(tx: Tx, identity: CrmIdentity) {
  await currentTenant(tx, "crmNeedsReauth");
  await tx.update(c).set({ status: "needs_reauth" }).where(bound(identity));
}
