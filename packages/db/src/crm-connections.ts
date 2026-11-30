import type { SyncConnection } from "@earshot/crm/outbox";
import {
  type AuditSigner,
  type CrmIdentity,
  crmKeyContext,
  openSecret,
  sealSecret,
  type UserGrant,
} from "@earshot/keys/server";
import { and, asc, eq, gt, inArray, isNull, lte, sql } from "drizzle-orm";
import { recordAudit, writeCheckpoint } from "./audit-chain";
import { crmConnections as c, crmOAuthStates as states, workspaceMembers } from "./schema";
import type { ConnectionSource } from "./sync-store";
import { currentTenant } from "./tenant";
import { sealedOf } from "./vault";

type Tx = Parameters<ConnectionSource>[0];
const summaryColumns = {
  id: c.id,
  authType: c.authType,
  revision: c.credentialRevision,
  provider: c.provider,
  apiBase: c.apiBase,
  accountName: c.accountName,
  accountId: c.accountId,
  status: c.status,
  createdAt: c.createdAt,
};
type SummaryRow = Pick<typeof c.$inferSelect, Exclude<keyof typeof summaryColumns, "revision">> & {
  revision: number;
};
function isProvider(provider: string): provider is SyncConnection["provider"] {
  return provider === "twenty" || provider === "attio" || provider === "hubspot";
}
function summary(row: SummaryRow) {
  if (
    !isProvider(row.provider) ||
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
    authType: row.authType,
    revision: row.revision,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  } as const;
}
export async function listCrmConnections(tx: Tx) {
  const { userId } = await currentTenant(tx, "listCrmConnections");
  return (
    await tx
      .select({ ...summaryColumns, grantOwnerId: c.grantOwnerId })
      .from(c)
      .where(inArray(c.status, ["active", "needs_reauth"]))
      .orderBy(asc(c.createdAt))
  ).flatMap((row) => {
    const item = summary(row);
    return item
      ? [{ ...item, canAuthorizePersonal: !row.grantOwnerId || row.grantOwnerId === userId }]
      : [];
  });
}
export const storedConnection: ConnectionSource = async (tx, id) => {
  const { workspaceId, userId } = await currentTenant(tx, "storedConnection");
  const [row] = await tx
    .select({
      ...summaryColumns,
      grantOwnerId: c.grantOwnerId,
      grantActorId: c.grantActorId,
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
    !isProvider(row.provider) ||
    (row.authType === "oauth_user" && (row.grantOwnerId !== userId || !row.grantActorId)) ||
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
    ...(row.authType === "oauth_user" && row.grantOwnerId && row.grantActorId
      ? { privateGrant: { ownerId: row.grantOwnerId, actorId: row.grantActorId } }
      : {}),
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
async function audit(
  tx: Tx,
  action: string,
  id: string,
  auth: Audit,
  provider: string,
  evidence: Record<string, string> = {},
) {
  const { head } = await recordAudit(tx, [
    {
      action,
      subjectType: "crm_connection",
      subjectId: id,
      detail: {
        provider,
        connectionId: id,
        ...evidence,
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
      authType: connection.provider === "attio" ? "workspace_token" : "service_key",
      cachedSchema: connection.schema,
      fieldMapping: connection.mapping,
      ...sealed,
    })
    .onConflictDoNothing()
    .returning(summaryColumns);
  if (!row) return null;
  await audit(tx, "crm.connected", row.id, auth, row.provider);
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
    .returning({ id: c.id, provider: c.provider });
  if (!row) return false;
  await audit(tx, "crm.disconnected", id, auth, row.provider);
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
    .where(and(bound(identity), isNull(c.grantOwnerId)));
  if (!row) return null;
  return openSecret(master, sealedOf(row), crmKeyContext(identity));
}
export async function crmNeedsReauth(tx: Tx, identity: CrmIdentity, revision?: number) {
  await currentTenant(tx, "crmNeedsReauth");
  await tx
    .update(c)
    .set({ status: "needs_reauth", updatedAt: sql`${c.updatedAt}` })
    .where(
      and(bound(identity), revision === undefined ? undefined : eq(c.credentialRevision, revision)),
    );
}

type Binding = CrmIdentity & {
  writer?: string | undefined;
  actor?: string | undefined;
  configuredAt?: string | undefined;
};
function grantContext(b: CrmIdentity, user: string, actor: string) {
  return JSON.stringify([crmKeyContext(b), "hubspot_user", user, actor]);
}
function grantOf(raw: string, b: CrmIdentity, actor: string): UserGrant {
  const value = JSON.parse(raw) as UserGrant;
  if (
    !value ||
    value.portal !== b.accountId ||
    value.actor !== actor ||
    !value.refresh ||
    !value.access ||
    !Number.isFinite(value.expires)
  )
    throw Error("Invalid credential binding");
  return value;
}
export async function crmAuthorization(
  tx: Tx,
  b: Binding,
  master: CryptoKey,
  now: Date,
  refresh: (g: UserGrant) => Promise<UserGrant | null>,
  validate?: (g: UserGrant) => Promise<boolean>,
) {
  const tenant = await currentTenant(tx, "crmAuthorization");
  if (tenant.workspaceId !== b.workspaceId) return null;
  const [r] = await tx.select().from(c).where(bound(b)).for("update");
  if (!r || (b.configuredAt && r.updatedAt.toISOString() !== b.configuredAt)) return null;
  if (r.authType !== "oauth_user") {
    if (b.writer || b.actor) return null;
    return {
      key: await openSecret(master, sealedOf(r), crmKeyContext(b)),
      revision: r.credentialRevision,
    };
  }
  if (!b.writer || !b.actor || r.grantOwnerId !== b.writer || r.grantActorId !== b.actor)
    return null;
  const [member] = await tx
    .select({ id: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, b.workspaceId),
        eq(workspaceMembers.userId, b.writer),
        eq(workspaceMembers.role, "owner"),
      ),
    );
  if (!member) return null;
  const context = grantContext(b, b.writer, b.actor);
  const g = grantOf(await openSecret(master, sealedOf(r), context), b, b.actor);
  if (g.expires > now.getTime() + 60000) {
    if (validate && !(await validate(g))) {
      await crmNeedsReauth(tx, b, r.credentialRevision);
      return null;
    }
    return { key: g.access, revision: r.credentialRevision };
  }
  const next = await refresh(g);
  if (!next) {
    await crmNeedsReauth(tx, b, r.credentialRevision);
    return null;
  }
  if (next.portal !== g.portal || next.actor !== g.actor || next.client !== g.client)
    throw Error("Invalid refreshed credential binding");
  const sealed = await sealSecret(master, JSON.stringify(next), context);
  await tx
    .update(c)
    .set({
      ...sealed,
      credentialRevision: r.credentialRevision + 1,
      updatedAt: sql`${c.updatedAt}`,
    })
    .where(bound(b));
  return { key: next.access, revision: r.credentialRevision + 1 };
}
export async function rotateCrmConnection(
  tx: Tx,
  b: SyncConnection,
  revision: number,
  key: string,
  master: CryptoKey,
  auth: Audit,
) {
  const { workspaceId } = await owner(tx);
  const [r] = await tx
    .select()
    .from(c)
    .where(
      and(
        eq(c.workspaceId, workspaceId),
        eq(c.id, b.id),
        eq(c.provider, b.provider),
        eq(c.accountId, b.accountId),
        eq(c.apiBase, b.apiBase),
        eq(c.credentialRevision, revision),
        inArray(c.status, ["active", "needs_reauth"]),
      ),
    )
    .for("update");
  if (!r) return null;
  const sealed = await sealSecret(master, key, crmKeyContext({ ...b, workspaceId }));
  const [updated] = await tx
    .update(c)
    .set({
      ...sealed,
      authType: b.provider === "attio" ? "workspace_token" : "service_key",
      grantOwnerId: null,
      grantActorId: null,
      cachedSchema: b.schema,
      // Replacing a credential must preserve the mapping selected for this connection.
      fieldMapping: r.fieldMapping ?? b.mapping,
      status: "active",
      credentialRevision: r.credentialRevision + 1,
      mirrorDueAt: new Date(),
      mirrorLeaseUntil: null,
      mirrorGeneration: r.mirrorGeneration + 1,
      mirrorCursor: null,
    })
    .where(eq(c.id, b.id))
    .returning(summaryColumns);
  await audit(tx, "crm.credential_rotated", b.id, auth, b.provider, {
    previousMode: r.authType,
    mode: b.provider === "attio" ? "workspace_token" : "service_key",
  });
  return updated ? summary(updated) : null;
}
export async function startCrmOAuth(
  tx: Tx,
  id: string,
  revision: number,
  digest: string,
  sessionId: string,
  now: Date,
  expiry: Date,
) {
  const tenant = await owner(tx);
  const [r] = await tx
    .select({ id: c.id })
    .from(c)
    .where(
      and(
        eq(c.workspaceId, tenant.workspaceId),
        eq(c.id, id),
        eq(c.credentialRevision, revision),
        eq(c.provider, "hubspot"),
        inArray(c.status, ["active", "needs_reauth"]),
        sql`(${c.grantOwnerId} IS NULL OR ${c.grantOwnerId}=${tenant.userId})`,
      ),
    );
  if (!r) return false;
  await tx.delete(states).where(lte(states.expiresAt, now));
  await tx
    .insert(states)
    .values({ digest, ...tenant, connectionId: id, revision, sessionId, expiresAt: expiry });
  return true;
}
export async function consumeCrmOAuth(tx: Tx, digest: string, sessionId: string, now: Date) {
  const tenant = await owner(tx);
  const [s] = await tx
    .delete(states)
    .where(
      and(
        eq(states.digest, digest),
        eq(states.sessionId, sessionId),
        eq(states.userId, tenant.userId),
        eq(states.workspaceId, tenant.workspaceId),
        gt(states.expiresAt, now),
      ),
    )
    .returning();
  if (!s) return null;
  const [r] = await tx
    .select({
      id: c.id,
      portal: c.accountId,
      actor: c.grantActorId,
      revision: c.credentialRevision,
    })
    .from(c)
    .where(
      and(
        eq(c.workspaceId, tenant.workspaceId),
        eq(c.id, s.connectionId),
        eq(c.credentialRevision, s.revision),
        eq(c.provider, "hubspot"),
        inArray(c.status, ["active", "needs_reauth"]),
      ),
    );
  return r?.portal ? { id: r.id, portal: r.portal, actor: r.actor, revision: r.revision } : null;
}
export async function activateCrmOAuth(
  tx: Tx,
  id: string,
  revision: number,
  g: UserGrant,
  master: CryptoKey,
  auth: Audit,
) {
  const tenant = await owner(tx);
  const b = {
    ...tenant,
    id,
    provider: "hubspot",
    apiBase: "https://api.hubapi.com",
    accountId: g.portal,
  };
  const [r] = await tx
    .select()
    .from(c)
    .where(
      and(
        eq(c.workspaceId, tenant.workspaceId),
        eq(c.id, id),
        eq(c.provider, "hubspot"),
        eq(c.apiBase, b.apiBase),
        eq(c.accountId, g.portal),
        eq(c.credentialRevision, revision),
        inArray(c.status, ["active", "needs_reauth"]),
      ),
    )
    .for("update");
  if (
    !r?.cachedSchema ||
    !r.fieldMapping ||
    (r.grantActorId && (r.grantOwnerId !== tenant.userId || r.grantActorId !== g.actor))
  )
    return false;
  const sealed = await sealSecret(
    master,
    JSON.stringify(g),
    grantContext(b, tenant.userId, g.actor),
  );
  await tx
    .update(c)
    .set({
      ...sealed,
      authType: "oauth_user",
      grantActorId: g.actor,
      grantOwnerId: tenant.userId,
      credentialRevision: revision + 1,
      status: "active",
      mirrorLeaseUntil: null,
      mirrorGeneration: r.mirrorGeneration + 1,
    })
    .where(eq(c.id, id));
  await audit(tx, "crm.user_grant_connected", id, auth, "hubspot", {
    mode: "oauth_user",
    grantOwnerId: tenant.userId,
    grantActorId: g.actor,
    accountId: g.portal,
  });
  return true;
}
export async function priorUserGrant(tx: Tx, id: string, master: CryptoKey | null) {
  const { workspaceId } = await owner(tx);
  const [r] = await tx
    .select()
    .from(c)
    .where(
      and(
        eq(c.workspaceId, workspaceId),
        eq(c.id, id),
        eq(c.authType, "oauth_user"),
        inArray(c.status, ["active", "needs_reauth"]),
      ),
    )
    .for("update");
  if (!r?.grantOwnerId || !r.grantActorId || !r.apiBase || !r.accountId) return null;
  const b = { workspaceId, id, provider: r.provider, apiBase: r.apiBase, accountId: r.accountId };
  if (!master) return { refresh: null };
  try {
    const grant = grantOf(
      await openSecret(master, sealedOf(r), grantContext(b, r.grantOwnerId, r.grantActorId)),
      b,
      r.grantActorId,
    );
    return { refresh: grant.refresh };
  } catch {
    // A damaged or unavailable old envelope must not prevent local removal.
    return { refresh: null };
  }
}
