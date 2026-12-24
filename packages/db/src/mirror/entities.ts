import type { CrmChange } from "@earshot/crm";
import { phoneticKeys } from "@earshot/understanding/names";
import { and, eq, gt, sql } from "drizzle-orm";
import { asFieldValue, type CrmChangeInput, recordCrmChanges } from "../crm-history";
import { crmEntityChanges, crmEntities as entities } from "../schema";
import type { ConnectionSource } from "../sync-store";

/** A stable local UUID for this provider record, namespaced by the tenant, connection and object. */
async function mirrorId(
  workspaceId: string,
  connectionId: string,
  object: string,
  externalId: string,
) {
  const bytes = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(
        JSON.stringify(["earshot.mirror.v1", workspaceId, connectionId, object, externalId]),
      ),
    ),
  );
  bytes[6] = ((bytes[6] ?? 0) & 15) | 128;
  bytes[8] = ((bytes[8] ?? 0) & 63) | 128;
  const hex = Array.from(bytes.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
/** The connection row is locked by the caller for the whole page and its cursor update. */
export async function applyMirrorChange(
  tx: Parameters<ConnectionSource>[0],
  workspaceId: string,
  connectionId: string,
  change: CrmChange,
) {
  const { object: kind, id: externalId } = change.ref;
  if (change.kind !== "changed" || (kind !== "company" && kind !== "contact" && kind !== "deal"))
    return;
  const changedAt = new Date(change.at);
  if (!Number.isFinite(changedAt.getTime()) || !externalId || externalId.length > 256)
    throw Error("Invalid CRM change");
  const [previous] = await tx
    .select({
      id: entities.id,
      name: entities.name,
      properties: entities.properties,
      sourceUpdatedAt: entities.sourceUpdatedAt,
      aliases: entities.aliases,
    })
    .from(entities)
    .where(
      and(
        eq(entities.workspaceId, workspaceId),
        eq(entities.connectionId, connectionId),
        eq(entities.kind, kind),
        eq(entities.externalId, externalId),
      ),
    )
    .for("update");
  if (previous?.sourceUpdatedAt && previous.sourceUpdatedAt > changedAt) return;
  // An outbox conflict can have observed one field more recently than this overlapping provider page.
  const different =
    previous &&
    Object.entries(change.values).some(
      ([field, value]) => asFieldValue(previous.properties[field]) !== value,
    );
  const newer = new Set(
    previous && different
      ? (
          await tx
            .selectDistinct({ field: crmEntityChanges.field })
            .from(crmEntityChanges)
            .where(
              and(
                eq(crmEntityChanges.entityId, previous.id),
                gt(crmEntityChanges.changedAt, changedAt),
              ),
            )
        ).map((row) => row.field)
      : [],
  );
  const name = change.name?.trim() || previous?.name;
  if (!name) return;
  const id = previous?.id ?? (await mirrorId(workspaceId, connectionId, kind, externalId));
  const history: CrmChangeInput[] = [];
  if (name !== previous?.name)
    history.push({
      entityId: id,
      field: "name",
      old: previous?.name ?? null,
      new: name,
      source: "sync",
      changedAt,
    });
  const properties = { ...previous?.properties };
  let differs = history.length > 0;
  for (const [field, value] of Object.entries(change.values)) {
    if (!/^[a-z][A-Za-z0-9]{0,63}$/.test(field) || field === "name")
      throw Error("Invalid mirror field");
    if (newer.has(field)) continue;
    const old = asFieldValue(properties[field]);
    // A field this copy never held is one Earshot has only started to read. The CRM didn't change it.
    const started = previous !== undefined && !(field in previous.properties);
    if (old !== value && !started)
      history.push({ entityId: id, field, old, new: value, source: "sync", changedAt });
    if (old !== value || started) differs = true;
    properties[field] = value;
  }
  if (previous) {
    if (!differs && previous.sourceUpdatedAt?.getTime() === changedAt.getTime()) return;
    await tx
      .update(entities)
      .set(
        differs
          ? {
              name,
              properties,
              phoneticKeys: phoneticKeys([name, ...previous.aliases]),
              sourceUpdatedAt: changedAt,
              updatedAt: sql`greatest(${entities.updatedAt},${changedAt.toISOString()}::timestamptz)`,
            }
          : { sourceUpdatedAt: changedAt, updatedAt: sql`${entities.updatedAt}` },
      )
      .where(eq(entities.id, id));
  } else {
    await tx.insert(entities).values({
      id,
      workspaceId,
      connectionId,
      kind,
      externalId,
      name,
      properties,
      phoneticKeys: phoneticKeys(name),
      updatedAt: changedAt,
      sourceUpdatedAt: changedAt,
    });
  }
  if (history.length) await recordCrmChanges(tx, history);
}
