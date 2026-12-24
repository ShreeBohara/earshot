import type { ChangePage, CrmAdapter, CrmContext } from "@earshot/crm";
import type { SyncConnection } from "@earshot/crm/outbox";
import { and, asc, eq, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { storedConnection } from "../crm-connections";
import { crmConnections as c } from "../schema";
import type { ConnectionSource } from "../sync-store";
import type { syncSweepCandidates } from "../sync-sweep";
import { TENANT_ROLE, withTenant } from "../tenant";
import { applyMirrorChange } from "./entities";

export const MIRROR_INTERVAL_MS = 5 * 60_000;
const LEASE_MS = 120_000;
export type MirrorDb = Parameters<typeof syncSweepCandidates>[0];
export interface MirrorTarget {
  workspaceId: string;
  connectionId: string;
}
export interface MirrorPollOptions {
  db: MirrorDb;
  adapter?: Pick<CrmAdapter, "changes">;
  adapters?: Partial<Record<SyncConnection["provider"], Pick<CrmAdapter, "changes">>>;
  connect: (connection: SyncConnection) => CrmContext;
  now?: () => Date;
}
export async function dueMirrors(db: MirrorDb, now: Date, limit = 5): Promise<MirrorTarget[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql.raw(`set local role ${TENANT_ROLE}`));
    const result: unknown = await tx.execute(
      sql`select workspace_id::text as "workspaceId",connection_id::text as "connectionId" from public.crm_mirror_due(${now.toISOString()}::timestamptz,${limit}::integer)`,
    );
    return (
      Array.isArray(result) ? result : (result as { rows: MirrorTarget[] }).rows
    ) as MirrorTarget[];
  });
}
function match(target: MirrorTarget) {
  return and(
    eq(c.workspaceId, target.workspaceId),
    eq(c.id, target.connectionId),
    eq(c.status, "active"),
    isNull(c.grantOwnerId),
  );
}
/** Recheck the pinned identity after remote I/O. A newer lease fences every old page and error. */
export async function pollMirror(
  target: MirrorTarget,
  options: MirrorPollOptions,
): Promise<"idle" | "advanced" | "complete" | "retry"> {
  const clock = options.now ?? (() => new Date());
  const tenant = { workspaceId: target.workspaceId, userId: "earshot:mirror" };
  const now = clock();
  const claim = await withTenant(options.db, tenant, async (tx) => {
    const [row] = await tx
      .update(c)
      .set({
        mirrorLeaseUntil: new Date(now.getTime() + LEASE_MS),
        mirrorGeneration: sql`${c.mirrorGeneration}+1`,
        updatedAt: sql`${c.updatedAt}`,
      })
      .where(
        and(
          match(target),
          lte(c.mirrorDueAt, now),
          or(isNull(c.mirrorLeaseUntil), lte(c.mirrorLeaseUntil, now)),
        ),
      )
      .returning({
        generation: c.mirrorGeneration,
        cursor: c.mirrorCursor,
        failures: c.mirrorFailures,
      });
    if (!row) return null;
    const connection = await storedConnection(tx, target.connectionId);
    return connection && !connection.privateGrant ? { ...row, connection } : null;
  });
  if (!claim) return "idle";
  const fenced = and(
    match(target),
    eq(c.mirrorGeneration, claim.generation),
    eq(c.apiBase, claim.connection.apiBase),
    eq(c.accountId, claim.connection.accountId),
  );
  try {
    const ctx = options.connect(claim.connection);
    if (
      ctx.connection.id !== target.connectionId ||
      ctx.connection.accountId !== claim.connection.accountId ||
      ctx.connection.apiBase !== claim.connection.apiBase
    )
      throw Error("Invalid mirror destination");
    const adapter = options.adapters?.[claim.connection.provider] ?? options.adapter;
    if (!adapter) throw Error("CRM mirror provider unavailable");
    const page: ChangePage = await adapter.changes(claim.cursor, ctx);
    if (
      !page.cursor ||
      page.cursor.length > 8192 ||
      new TextEncoder().encode(page.cursor).byteLength > 8192 ||
      page.changes.length > 200 ||
      (page.more && page.cursor === claim.cursor)
    )
      throw Error("Invalid CRM page");
    return await withTenant(options.db, tenant, async (tx) => {
      const [row] = await tx.select({ id: c.id }).from(c).where(fenced).for("update");
      if (!row) return "idle" as const;
      for (const change of page.changes)
        await applyMirrorChange(tx, target.workspaceId, target.connectionId, change);
      const done = clock();
      await tx
        .update(c)
        .set({
          mirrorCursor: page.cursor,
          mirrorLeaseUntil: null,
          mirrorFailures: 0,
          mirrorDueAt: page.more ? done : new Date(done.getTime() + MIRROR_INTERVAL_MS),
          updatedAt: sql`${c.updatedAt}`,
        })
        .where(fenced);
      return page.more ? ("advanced" as const) : ("complete" as const);
    });
  } catch {
    await withTenant(options.db, tenant, (tx) =>
      tx
        .update(c)
        .set({
          mirrorLeaseUntil: null,
          mirrorFailures: Math.min(6, claim.failures + 1),
          mirrorDueAt: new Date(
            clock().getTime() +
              Math.min(MIRROR_INTERVAL_MS, 15_000 * 2 ** Math.min(6, claim.failures)),
          ),
          updatedAt: sql`${c.updatedAt}`,
        })
        .where(fenced),
    );
    return "retry";
  }
}
export async function pollDueMirrors(options: MirrorPollOptions) {
  const targets = await dueMirrors(options.db, options.now?.() ?? new Date());
  for (const target of targets) await pollMirror(target, options);
}
/** Connections with something to read: `crm_mirror_due`'s rule (migration 0024), leases aside. */
export function mirrorDue(now: Date) {
  return and(
    eq(c.status, "active"),
    inArray(c.provider, ["hubspot", "twenty", "attio"]),
    isNull(c.grantOwnerId),
    isNotNull(c.accountId),
    isNotNull(c.apiBase),
    isNotNull(c.cachedSchema),
    isNotNull(c.fieldMapping),
    lte(c.mirrorDueAt, now),
  );
}
/**
 * Reads the CRM changes these workspaces are due (docs/adr/0075). `crm_mirror_due` won't do here: it
 * answers the most overdue connections anywhere, and those are the ones nobody has used for longest.
 * Every due connection gets a page, then the ones with more get another, in turns, until it's `until`.
 */
export async function pollWorkspaceMirrors(
  workspaceIds: readonly string[],
  until: Date,
  options: MirrorPollOptions,
): Promise<void> {
  const clock = options.now ?? (() => new Date());
  let targets: MirrorTarget[] = [];
  for (const workspaceId of workspaceIds) {
    const due = await withTenant(
      options.db,
      { workspaceId, userId: "earshot:mirror" },
      (tx) =>
        tx
          .select({ connectionId: c.id })
          .from(c)
          .where(and(eq(c.workspaceId, workspaceId), mirrorDue(clock())))
          .orderBy(asc(c.mirrorDueAt), asc(c.id)),
      "read only",
    );
    targets.push(...due.map(({ connectionId }) => ({ workspaceId, connectionId })));
  }
  while (targets.length > 0) {
    const more: MirrorTarget[] = [];
    for (const target of targets)
      if ((await pollMirror(target, options)) === "advanced") more.push(target);
    targets = clock() < until ? more : [];
  }
}
/** Outbox receipts identify touched records but not all their fields. Bring forward the next read. */
export async function wakeMirror(
  tx: Parameters<ConnectionSource>[0],
  workspaceId: string,
  id: string,
  at: Date,
) {
  await tx
    .update(c)
    .set({
      mirrorDueAt: sql`least(${c.mirrorDueAt}, ${at.toISOString()}::timestamptz)`,
      updatedAt: sql`${c.updatedAt}`,
    })
    .where(match({ workspaceId, connectionId: id }));
}
