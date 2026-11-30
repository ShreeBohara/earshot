-- Existing connections without verified identity remain unusable. Their mirrors and job history remain intact.
ALTER TABLE crm_connections ADD COLUMN account_id text, ADD COLUMN account_name text,
  ADD COLUMN api_base text, ADD COLUMN cached_schema jsonb, ADD COLUMN field_mapping jsonb;
--> statement-breakpoint
CREATE UNIQUE INDEX crm_connections_active_account ON crm_connections(workspace_id,provider,api_base,account_id)
  WHERE status <> 'disconnected';
--> statement-breakpoint
ALTER TABLE audit_checkpoints DROP CONSTRAINT audit_checkpoints_request_check;
--> statement-breakpoint
ALTER TABLE audit_checkpoints ADD CONSTRAINT audit_checkpoints_request_check
  CHECK (request in ('review','flush','policy','export','sync','connection'));
