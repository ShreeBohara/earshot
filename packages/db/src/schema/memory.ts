import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { crmEntities } from "./crm";
import { proposals } from "./proposals";
import { sessions } from "./sessions";
import { workspaceId } from "./workspaces";

/**
 * The commitment ledger (Phase 7 WP4, migration 0025; docs/adr/0059): promises made on calls, by
 * the rep or the prospect. A projection plus the rep's own state: each accepted commitment
 * proposal makes one row (`rebuildProjections`, ../commitments.ts), whose text, counterpart, due
 * date, evidence, and record follow the log; its status is the rep's, and so is its owner once the
 * rep sets it.
 */
export const commitments = pgTable(
  "commitments",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    /** The debrief it was said in. */
    sessionId: uuid("session_id").notNull(),
    /** The commitment proposal it comes from: one row per proposal. */
    proposalId: uuid("proposal_id").notNull(),
    /** Who promised: `rep` or `prospect`. */
    owner: text().notNull(),
    /**
     * How `owner` was decided: read from the rep's words (`said`), `assumed` for want of them (the
     * ledger asks the rep to confirm), or `set` by the rep, which a rebuild never overwrites.
     */
    ownerSource: text("owner_source").notNull(),
    /** The other party, as said on the call. */
    counterpart: text(),
    text: text().notNull(),
    /** The due date, as the proposal normalized it against the call's time and time zone. */
    dueDate: date("due_date", { mode: "string" }),
    /** The rep's: `open` until they mark it kept, missed, or cancelled. */
    status: text().notNull().default("open"),
    /**
     * False once its proposal is no longer accepted (undone, rejected, or replaced by a
     * correction): the row stays only because the rep changed its status.
     */
    backed: boolean().notNull().default(true),
    /**
     * The record it's about, by ADR 0058's target rule (the account pages'): the record the
     * reviewer chose or the linker linked, else the company said with it; null for none.
     */
    entityId: uuid("entity_id"),
    /** When the turn that said it was said. */
    saidAt: timestamp("said_at", { withTimezone: true }).notNull(),
    /** The proposal fields' evidence, each `{ field, utteranceId, span, audioMs }`. */
    evidence: jsonb().$type<unknown[]>().notNull().default([]),
    /** The CRM task this commitment created, once synced. */
    crmTaskExternalId: text("crm_task_external_id"),
    /** When the rep last changed the status, and who: both null until they do. */
    statusChangedAt: timestamp("status_changed_at", { withTimezone: true }),
    statusChangedBy: text("status_changed_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** When the log or the rep last changed the row. */
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // The record's foreign key is migration 0025's SQL: ON DELETE SET NULL (entity_id) clears the
    // record and keeps the workspace, which Drizzle can't express (as proposals' target).
    foreignKey({
      name: "commitments_session_fk",
      columns: [t.workspaceId, t.sessionId],
      foreignColumns: [sessions.workspaceId, sessions.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "commitments_proposal_fk",
      columns: [t.workspaceId, t.proposalId],
      foreignColumns: [proposals.workspaceId, proposals.id],
    }).onDelete("cascade"),
    unique("commitments_workspace_id_proposal_id_unique").on(t.workspaceId, t.proposalId),
    index("commitments_workspace_id_status_due_date_idx").on(t.workspaceId, t.status, t.dueDate),
    index("commitments_session_id_idx").on(t.sessionId),
    index("commitments_workspace_id_entity_id_idx").on(t.workspaceId, t.entityId),
    check("commitments_owner_check", sql`${t.owner} in ('rep', 'prospect')`),
    check("commitments_owner_source_check", sql`${t.ownerSource} in ('said', 'assumed', 'set')`),
    check("commitments_status_check", sql`${t.status} in ('open', 'kept', 'missed', 'cancelled')`),
    check(
      "commitments_status_changed_check",
      sql`(${t.statusChangedAt} is null) = (${t.statusChangedBy} is null)`,
    ),
  ],
);

/**
 * Facts about CRM entities with the dates they were true, so changes stay visible
 * (for example "champion: Sarah → Raj, from Oct 3").
 */
export const facts = pgTable(
  "facts",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    entityId: uuid("entity_id").notNull(),
    key: text().notNull(),
    value: jsonb().notNull(),
    validFrom: timestamp("valid_from", { withTimezone: true }).notNull().defaultNow(),
    /** Null while the fact is still true. */
    validTo: timestamp("valid_to", { withTimezone: true }),
    evidence: jsonb().$type<unknown[]>().notNull().default([]),
  },
  (t) => [
    foreignKey({
      name: "facts_entity_fk",
      columns: [t.workspaceId, t.entityId],
      foreignColumns: [crmEntities.workspaceId, crmEntities.id],
    }).onDelete("cascade"),
    index("facts_workspace_id_entity_id_key_idx").on(t.workspaceId, t.entityId, t.key),
    check("facts_validity_check", sql`${t.validTo} is null or ${t.validTo} > ${t.validFrom}`),
  ],
);
