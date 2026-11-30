ALTER TABLE crm_connections ADD COLUMN grant_owner_id text, ADD COLUMN grant_actor_id text, ADD COLUMN credential_revision integer NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE crm_connections ADD CONSTRAINT crm_grant_binding CHECK (
 (auth_type <> 'oauth_user' AND grant_owner_id IS NULL AND grant_actor_id IS NULL) OR (provider='hubspot' AND auth_type='oauth_user' AND grant_owner_id IS NOT NULL AND grant_actor_id IS NOT NULL));
--> statement-breakpoint
CREATE TABLE crm_oauth_states (digest text PRIMARY KEY, workspace_id uuid NOT NULL CONSTRAINT crm_oauth_states_workspace_id_workspaces_id_fk REFERENCES workspaces(id) ON DELETE CASCADE, user_id text NOT NULL, session_id text NOT NULL, connection_id uuid NOT NULL, revision integer NOT NULL, expires_at timestamptz NOT NULL, CONSTRAINT crm_oauth_owner_fk FOREIGN KEY (workspace_id,user_id) REFERENCES workspace_members(workspace_id,user_id) ON DELETE CASCADE, CONSTRAINT crm_oauth_connection_fk FOREIGN KEY (workspace_id,connection_id) REFERENCES crm_connections(workspace_id,id) ON DELETE CASCADE);
--> statement-breakpoint
ALTER TABLE crm_oauth_states ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON crm_oauth_states TO earshot_app
  USING (workspace_id = nullif(current_setting('app.workspace_id',true),'')::uuid)
  WITH CHECK (workspace_id = nullif(current_setting('app.workspace_id',true),'')::uuid);
--> statement-breakpoint
CREATE POLICY owner_state ON crm_oauth_states AS RESTRICTIVE TO earshot_app
  USING (user_id = nullif(current_setting('app.user_id',true),''))
  WITH CHECK (user_id = nullif(current_setting('app.user_id',true),''));
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON crm_oauth_states TO earshot_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.crm_mirror_due(p_now timestamptz,p_limit integer)
RETURNS TABLE(workspace_id uuid,connection_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.workspace_id,c.id FROM public.crm_connections c
 WHERE c.status='active' AND c.provider IN ('hubspot','twenty','attio') AND c.grant_owner_id IS NULL AND c.account_id IS NOT NULL AND c.api_base IS NOT NULL
   AND c.cached_schema IS NOT NULL AND c.field_mapping IS NOT NULL AND c.mirror_due_at <= p_now
   AND (c.mirror_lease_until IS NULL OR c.mirror_lease_until <= p_now)
 ORDER BY c.mirror_due_at,c.id LIMIT least(greatest(coalesce(p_limit,0),0),20)
$$;
