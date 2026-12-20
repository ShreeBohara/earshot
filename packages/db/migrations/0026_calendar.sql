-- Calendar sources (Phase 7 WP5a, docs/adr/0060): a member's calendars (calendar_feeds), each a
-- private ICS address the edge Worker's cron syncs, a .ics file uploaded once, or the sample
-- calendar; and their meetings (calendar_events), one row per occurrence, upserted on (feed, uid,
-- recurrence id) so a meeting keeps its id across syncs. An address is sealed like a CRM
-- credential and never stored in the clear. drizzle-kit generated the tables, keys, indexes, and
-- checks from src/schema/calendar.ts; row-level security, grants, and the cron's function are by
-- hand. A calendar is its member's alone: a restrictive policy binds every row to app.user_id, on
-- top of the workspace's tenant_isolation, so a colleague in the same workspace sees none of it.
CREATE TABLE "calendar_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"feed_id" uuid NOT NULL,
	"uid" text NOT NULL,
	"recurrence_id" text DEFAULT '' NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"time_zone" text,
	"title" text NOT NULL,
	"location" text,
	"organizer_email" text,
	"organizer_name" text,
	"attendees" jsonb NOT NULL,
	"cancelled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_events_occurrence_unique" UNIQUE("feed_id","uid","recurrence_id"),
	CONSTRAINT "calendar_events_span_check" CHECK ("calendar_events"."ends_at" >= "calendar_events"."starts_at"),
	CONSTRAINT "calendar_events_text_size" CHECK (char_length("calendar_events"."uid") between 1 and 255 and char_length("calendar_events"."recurrence_id") <= 64 and char_length("calendar_events"."title") <= 200 and coalesce(char_length("calendar_events"."location"), 0) <= 200 and coalesce(char_length("calendar_events"."time_zone"), 0) <= 64),
	CONSTRAINT "calendar_events_attendees_check" CHECK (jsonb_typeof("calendar_events"."attendees") = 'array' and jsonb_array_length("calendar_events"."attendees") <= 100)
);
--> statement-breakpoint
CREATE TABLE "calendar_feeds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"hint" text NOT NULL,
	"ciphertext" "bytea",
	"iv" "bytea",
	"wrapped_dek" "bytea",
	"dek_iv" "bytea",
	"etag" text,
	"last_modified" text,
	"last_attempt_at" timestamp with time zone,
	"last_synced_at" timestamp with time zone,
	"last_error" text,
	"last_error_status" integer,
	"notice" text,
	"sync_due_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_lease_until" timestamp with time zone,
	"sync_generation" integer DEFAULT 0 NOT NULL,
	"sync_failures" integer DEFAULT 0 NOT NULL,
	"sync_state" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_feeds_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "calendar_feeds_kind_check" CHECK ("calendar_feeds"."kind" in ('ics_url', 'ics_upload', 'sample')),
	CONSTRAINT "calendar_feeds_sealed_check" CHECK (("calendar_feeds"."kind" = 'ics_url') = ("calendar_feeds"."ciphertext" is not null and "calendar_feeds"."iv" is not null and "calendar_feeds"."wrapped_dek" is not null and "calendar_feeds"."dek_iv" is not null) and ("calendar_feeds"."ciphertext" is null) = ("calendar_feeds"."iv" is null) and ("calendar_feeds"."iv" is null) = ("calendar_feeds"."wrapped_dek" is null) and ("calendar_feeds"."wrapped_dek" is null) = ("calendar_feeds"."dek_iv" is null)),
	CONSTRAINT "calendar_feeds_hint_size" CHECK (char_length("calendar_feeds"."hint") between 1 and 200),
	CONSTRAINT "calendar_feeds_validators_size" CHECK (coalesce(octet_length("calendar_feeds"."etag"), 0) <= 1024 and coalesce(octet_length("calendar_feeds"."last_modified"), 0) <= 256),
	CONSTRAINT "calendar_feeds_error_check" CHECK ("calendar_feeds"."last_error" is null or "calendar_feeds"."last_error" in ('invalid_address', 'redirect_refused', 'too_many_redirects', 'unreachable', 'timeout', 'http_status', 'too_large', 'wrong_type', 'not_calendar', 'parse_failed', 'no_key')),
	CONSTRAINT "calendar_feeds_error_status_check" CHECK ("calendar_feeds"."last_error_status" is null or ("calendar_feeds"."last_error" = 'http_status' and "calendar_feeds"."last_error_status" between 100 and 599)),
	CONSTRAINT "calendar_feeds_notice_check" CHECK ("calendar_feeds"."notice" is null or "calendar_feeds"."notice" in ('truncated', 'too_complex')),
	CONSTRAINT "calendar_feeds_sync_state_check" CHECK ("calendar_feeds"."sync_state" is null or ("calendar_feeds"."kind" = 'ics_url' and jsonb_typeof("calendar_feeds"."sync_state") = 'object'))
);
--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_owner_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_members"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_feed_fk" FOREIGN KEY ("workspace_id","feed_id") REFERENCES "public"."calendar_feeds"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_feeds" ADD CONSTRAINT "calendar_feeds_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_feeds" ADD CONSTRAINT "calendar_feeds_owner_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_members"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "calendar_events_upcoming" ON "calendar_events" USING btree ("workspace_id","user_id","starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_feeds_one_upload" ON "calendar_feeds" USING btree ("workspace_id","user_id","kind") WHERE "calendar_feeds"."kind" in ('ics_upload', 'sample');--> statement-breakpoint
CREATE INDEX "calendar_feeds_sync_due" ON "calendar_feeds" USING btree ("sync_due_at","id") WHERE "calendar_feeds"."kind" = 'ics_url';
--> statement-breakpoint
ALTER TABLE calendar_feeds ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON calendar_feeds TO earshot_app
  USING (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY owner_rows ON calendar_feeds AS RESTRICTIVE TO earshot_app
  USING (user_id = nullif(current_setting('app.user_id', true), ''))
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), ''));
--> statement-breakpoint
ALTER TABLE calendar_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON calendar_events TO earshot_app
  USING (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY owner_rows ON calendar_events AS RESTRICTIVE TO earshot_app
  USING (user_id = nullif(current_setting('app.user_id', true), ''))
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), ''));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE calendar_feeds, calendar_events TO earshot_app;
--> statement-breakpoint
-- The cron finds the addresses due a sync step: their ids and owners only, never an address or a
-- sync's contents. Oldest due first, so a feed mid-sync (due again at once) waits its turn.
CREATE FUNCTION public.calendar_feeds_due(p_now timestamptz, p_limit integer)
RETURNS TABLE(workspace_id uuid, feed_id uuid, user_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT f.workspace_id, f.id, f.user_id FROM public.calendar_feeds f
 WHERE f.kind = 'ics_url' AND f.sync_due_at <= p_now
   AND (f.sync_lease_until IS NULL OR f.sync_lease_until <= p_now)
 ORDER BY f.sync_due_at, f.id LIMIT least(greatest(coalesce(p_limit,0),0),20)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.calendar_feeds_due(timestamptz,integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.calendar_feeds_due(timestamptz,integer) TO earshot_app;
