import type { CrmSchema } from "@earshot/crm";
import type { SyncConnection } from "@earshot/crm/outbox";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  halfvec,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { envelopeColumns, timestamps } from "./columns";
import { workspaceId, workspaceMembers } from "./workspaces";

/** A connected CRM. Its tokens are envelope-encrypted like `credentials`. */
export const crmConnections = pgTable(
  "crm_connections",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    provider: text().notNull(),
    /** For example `oauth` or `service_key`. */
    authType: text("auth_type").notNull(),
    grantOwnerId: text("grant_owner_id"),
    grantActorId: text("grant_actor_id"),
    credentialRevision: integer("credential_revision").notNull().default(1),
    ...envelopeColumns(),
    accountId: text("account_id"),
    accountName: text("account_name"),
    apiBase: text("api_base"),
    cachedSchema: jsonb("cached_schema").$type<CrmSchema>(),
    mirrorCursor: text("mirror_cursor"),
    mirrorDueAt: timestamp("mirror_due_at", { withTimezone: true }).notNull().defaultNow(),
    mirrorLeaseUntil: timestamp("mirror_lease_until", { withTimezone: true }),
    mirrorGeneration: integer("mirror_generation").notNull().default(0),
    mirrorFailures: integer("mirror_failures").notNull().default(0),
    fieldMapping: jsonb("field_mapping").$type<SyncConnection["mapping"]>(),
    /** The provider API version the adapter targets, for example HubSpot's `2026-09`. */
    apiVersion: text("api_version"),
    status: text().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    index("crm_connections_mirror_due")
      .on(t.mirrorDueAt, t.id)
      .where(sql`${t.status} = 'active' and ${t.accountId} is not null`),
    check(
      "crm_grant_binding",
      sql`(${t.authType} <> 'oauth_user' and ${t.grantOwnerId} is null and ${t.grantActorId} is null) or (${t.provider} = 'hubspot' and ${t.authType} = 'oauth_user' and ${t.grantOwnerId} is not null and ${t.grantActorId} is not null)`,
    ),
    check("crm_connections_mirror_cursor_size", sql`octet_length(${t.mirrorCursor}) <= 8192`),
    uniqueIndex("crm_connections_active_account")
      .on(t.workspaceId, t.provider, t.apiBase, t.accountId)
      .where(sql`${t.status} <> 'disconnected'`),
    // Child rows reference (workspace_id, id), so they can only point inside their own workspace.
    unique("crm_connections_workspace_id_id_unique").on(t.workspaceId, t.id),
    check("crm_connections_provider_check", sql`${t.provider} in ('hubspot', 'twenty', 'attio')`),
  ],
);

/**
 * The local mirror of CRM companies, contacts, and deals that entity linking searches
 * (docs/adr/0008). `connection_id` is null for records with no CRM behind them, such as the
 * demo CRM.
 */
export const crmEntities = pgTable(
  "crm_entities",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    connectionId: uuid("connection_id"),
    kind: text().notNull(),
    externalId: text("external_id").notNull(),
    name: text().notNull(),
    aliases: text().array().notNull().default(sql`'{}'::text[]`),
    /** Double Metaphone codes of the name and aliases, for sound-alike matching. */
    phoneticKeys: text("phonetic_keys").array().notNull().default(sql`'{}'::text[]`),
    sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
    /** Half precision keeps a 512-dimension embedding at about 1 KB. */
    embedding: halfvec({ dimensions: 512 }),
    properties: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    unique("crm_entities_workspace_id_id_unique").on(t.workspaceId, t.id),
    // NULLS NOT DISTINCT, so records without a connection are deduplicated too.
    unique("crm_entities_external_key_unique")
      .on(t.workspaceId, t.connectionId, t.kind, t.externalId)
      .nullsNotDistinct(),
    foreignKey({
      name: "crm_entities_connection_fk",
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [crmConnections.workspaceId, crmConnections.id],
    }).onDelete("cascade"),
    check("crm_entities_kind_check", sql`${t.kind} in ('company', 'contact', 'deal')`),
    index("crm_entities_name_trgm_idx").using("gin", t.name.op("gin_trgm_ops")),
    index("crm_entities_embedding_hnsw_idx").using("hnsw", t.embedding.op("halfvec_cosine_ops")),
  ],
);

/**
 * Where a change in the mirror's history came from (Phase 5 WP12, docs/adr/0008): `demo` for the
 * demo CRM's controls in the inbox, `sync` for Phase 6's sync with a real CRM. Nothing else.
 */
export const CRM_CHANGE_SOURCES = ["demo", "sync"] as const;
export type CrmChangeSource = (typeof CRM_CHANGE_SOURCES)[number];

/** A field's value as the history keeps it: a JSON scalar, or null for no value. */
export type CrmFieldValue = string | number | boolean | null;

/**
 * The mirror's history (Phase 5 spec decision 10, WP12; docs/adr/0008): one row per change to one
 * field of one `crm_entities` row, its value before (`old`) and after (`new`), when, and where the
 * change came from. `valueAt` (../crm-history.ts) reads a field's value at any time from it, so a
 * review card can tell the CRM's value when the rep spoke from its value now. A record's arrival is
 * a change of its `name` from null.
 *
 * Append-only for the app, like `audit_log`: its role may only read and insert here, in its own
 * workspace (migration 0017). Rows go with their record (`ON DELETE CASCADE` through the composite
 * key), and with the workspace. `old` and `new` are SQL NULL for no value. Ids are random UUIDs,
 * so they reveal nothing about other workspaces' activity.
 */
export const crmEntityChanges = pgTable(
  "crm_entity_changes",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    entityId: uuid("entity_id").notNull(),
    /** The field's name, as the record's properties spell it (`stage`, `closeDate`), or `name`. */
    field: text().notNull(),
    old: jsonb().$type<CrmFieldValue>(),
    new: jsonb().$type<CrmFieldValue>(),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
    /** `CRM_CHANGE_SOURCES`. */
    source: text().notNull(),
  },
  (t) => [
    // Composite, like every key between tenant tables, so no row can point into another workspace.
    foreignKey({
      name: "crm_entity_changes_entity_fk",
      columns: [t.workspaceId, t.entityId],
      foreignColumns: [crmEntities.workspaceId, crmEntities.id],
    }).onDelete("cascade"),
    index("crm_entity_changes_entity_field_idx").on(
      t.workspaceId,
      t.entityId,
      t.field,
      t.changedAt,
    ),
    check("crm_entity_changes_source_check", sql`${t.source} in ('demo', 'sync')`),
    check("crm_entity_changes_field_check", sql`${t.field} ~ '^[a-z][A-Za-z0-9]{0,63}$'`),
  ],
);

/** The kinds of activity the demo CRM keeps (Phase 6 WP2). */
export const CRM_DEMO_ACTIVITY_KINDS = ["note", "task", "meeting"] as const;
export type CrmDemoActivityKind = (typeof CRM_DEMO_ACTIVITY_KINDS)[number];

/** The longest body a demo activity keeps. */
export const MAX_DEMO_ACTIVITY_BODY_CHARS = 20_000;

/**
 * The demo CRM's notes, tasks, and meetings (Phase 6 WP2, migration 0020; docs/adr/0041): what the
 * demo adapter writes when an approval syncs to the demo CRM (`createDemoStore` in
 * ../demo-store.ts). Each is on one of the workspace's demo records, which it goes with (the
 * composite key cascades), and carries the marker of the write that made it (`write_id`, unique in
 * its workspace), so a retried write finds its first try instead of landing twice. A task has a due
 * time, and a meeting a start; the activity line ("via Earshot · ref es_…") ends every body.
 *
 * Append-only for the app, like `crm_entity_changes`: its role may only read and insert here, in its
 * own workspace. Exported with the account, as every tenant table is.
 */
export const crmDemoActivities = pgTable(
  "crm_demo_activities",
  {
    workspaceId: workspaceId(),
    id: uuid().primaryKey().defaultRandom(),
    /** `CRM_DEMO_ACTIVITY_KINDS`. */
    kind: text().notNull(),
    /** The demo record it's on. */
    entityId: uuid("entity_id").notNull(),
    /** The marker of the write that made it: `es_` and 20 base32 characters. */
    writeId: text("write_id").notNull(),
    body: text().notNull(),
    /** A task's due time; null for anything else. */
    dueAt: timestamp("due_at", { withTimezone: true }),
    /** A meeting's start; null for anything else. */
    startsAt: timestamp("starts_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("crm_demo_activities_workspace_id_write_id_unique").on(t.workspaceId, t.writeId),
    // Composite, like every key between tenant tables, so no activity can sit on another
    // workspace's record.
    foreignKey({
      name: "crm_demo_activities_entity_fk",
      columns: [t.workspaceId, t.entityId],
      foreignColumns: [crmEntities.workspaceId, crmEntities.id],
    }).onDelete("cascade"),
    index("crm_demo_activities_entity_idx").on(t.workspaceId, t.entityId, t.createdAt),
    check("crm_demo_activities_kind_check", sql`${t.kind} in ('note', 'task', 'meeting')`),
    check("crm_demo_activities_write_id_check", sql`${t.writeId} ~ '^es_[a-z2-7]{20}$'`),
    check(
      "crm_demo_activities_body_check",
      sql`char_length(${t.body}) between 1 and ${sql.raw(String(MAX_DEMO_ACTIVITY_BODY_CHARS))}`,
    ),
    check("crm_demo_activities_due_at_check", sql`${t.dueAt} is null or ${t.kind} = 'task'`),
    check(
      "crm_demo_activities_starts_at_check",
      sql`${t.startsAt} is null or ${t.kind} = 'meeting'`,
    ),
  ],
);

/** One-time OAuth state bound to the initiating Earshot session and the exact connection revision. */
export const crmOAuthStates = pgTable(
  "crm_oauth_states",
  {
    digest: text().primaryKey(),
    workspaceId: workspaceId(),
    userId: text("user_id").notNull(),
    sessionId: text("session_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    revision: integer().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    foreignKey({
      name: "crm_oauth_owner_fk",
      columns: [t.workspaceId, t.userId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId],
    }).onDelete("cascade"),
    foreignKey({
      name: "crm_oauth_connection_fk",
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [crmConnections.workspaceId, crmConnections.id],
    }).onDelete("cascade"),
  ],
);
