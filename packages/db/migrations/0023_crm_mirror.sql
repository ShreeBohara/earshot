ALTER TABLE crm_connections ADD COLUMN mirror_cursor text,
 ADD COLUMN mirror_due_at timestamptz NOT NULL DEFAULT now(), ADD COLUMN mirror_lease_until timestamptz,
 ADD COLUMN mirror_generation integer NOT NULL DEFAULT 0, ADD COLUMN mirror_failures integer NOT NULL DEFAULT 0,
 ADD CONSTRAINT crm_connections_mirror_cursor_size CHECK (octet_length(mirror_cursor) <= 8192);
--> statement-breakpoint
ALTER TABLE crm_entities ADD COLUMN source_updated_at timestamptz;
--> statement-breakpoint
CREATE INDEX crm_connections_mirror_due ON crm_connections(mirror_due_at,id) WHERE status='active' AND account_id IS NOT NULL;
--> statement-breakpoint
-- The cron can discover due identities only, never workspace credentials or cursor contents.
CREATE FUNCTION public.crm_mirror_due(p_now timestamptz,p_limit integer)
RETURNS TABLE(workspace_id uuid,connection_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.workspace_id,c.id FROM public.crm_connections c
 WHERE c.status='active' AND c.provider='twenty' AND c.account_id IS NOT NULL AND c.api_base IS NOT NULL
   AND c.cached_schema IS NOT NULL AND c.field_mapping IS NOT NULL AND c.mirror_due_at <= p_now
   AND (c.mirror_lease_until IS NULL OR c.mirror_lease_until <= p_now)
 ORDER BY c.mirror_due_at,c.id LIMIT least(greatest(coalesce(p_limit,0),0),20)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.crm_mirror_due(timestamptz,integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.crm_mirror_due(timestamptz,integer) TO earshot_app;
