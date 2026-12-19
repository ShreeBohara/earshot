-- The commitment ledger (Phase 7 WP4, docs/adr/0059): each accepted commitment proposal's row,
-- written by rebuildProjections (src/commitments.ts), and the rep's own state on it. Each row names
-- its debrief and its proposal (one row per proposal), the record it's about (ADR 0058's target
-- rule), when it was said, and how its owner was decided (`said`, `assumed`, or `set` by the rep);
-- when the rep last changed its status, and who; whether an accepted proposal still backs it; and
-- when it last changed. The due date becomes a date (`due_date`), as proposals normalize it: a day
-- in the call's time zone, not an instant. Nothing wrote the table before this migration, so its
-- new NOT NULL columns need no backfill. drizzle-kit generated the columns, keys, indexes, and
-- checks from src/schema; the record's foreign key is by hand. The table keeps the row-level
-- security and grants of migration 0004.
ALTER TABLE "commitments" ADD COLUMN "session_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "commitments" ADD COLUMN "proposal_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "commitments" ADD COLUMN "owner_source" text NOT NULL;--> statement-breakpoint
ALTER TABLE "commitments" ADD COLUMN "due_date" date;--> statement-breakpoint
ALTER TABLE "commitments" ADD COLUMN "backed" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "commitments" ADD COLUMN "entity_id" uuid;--> statement-breakpoint
ALTER TABLE "commitments" ADD COLUMN "said_at" timestamp with time zone NOT NULL;--> statement-breakpoint
ALTER TABLE "commitments" ADD COLUMN "status_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "commitments" ADD COLUMN "status_changed_by" text;--> statement-breakpoint
ALTER TABLE "commitments" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."sessions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_proposal_fk" FOREIGN KEY ("workspace_id","proposal_id") REFERENCES "public"."proposals"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "commitments_workspace_id_status_due_date_idx" ON "commitments" USING btree ("workspace_id","status","due_date");--> statement-breakpoint
CREATE INDEX "commitments_session_id_idx" ON "commitments" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "commitments_workspace_id_entity_id_idx" ON "commitments" USING btree ("workspace_id","entity_id");--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_workspace_id_proposal_id_unique" UNIQUE("workspace_id","proposal_id");--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_owner_source_check" CHECK ("commitments"."owner_source" in ('said', 'assumed', 'set'));--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_status_changed_check" CHECK (("commitments"."status_changed_at" is null) = ("commitments"."status_changed_by" is null));--> statement-breakpoint
DROP INDEX "commitments_workspace_id_status_due_at_idx";--> statement-breakpoint
ALTER TABLE "commitments" DROP COLUMN "due_at";
--> statement-breakpoint
-- As proposals' target (migration 0004): deleting a record clears the commitment's and leaves its
-- workspace alone, which drizzle-kit can't express.
ALTER TABLE commitments ADD CONSTRAINT commitments_entity_fk
  FOREIGN KEY (workspace_id, entity_id) REFERENCES crm_entities (workspace_id, id)
  ON DELETE SET NULL (entity_id);
