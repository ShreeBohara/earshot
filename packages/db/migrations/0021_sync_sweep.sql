ALTER TABLE public.sync_jobs
  ADD COLUMN approval_hash text,
  ADD COLUMN plan_hash text,
  ADD COLUMN write_progress jsonb NOT NULL DEFAULT '{"next":0,"sender":null}'::jsonb;
--> statement-breakpoint
-- The owner-only cursor is locked for the selection transaction, never while checking Workflows.
INSERT INTO public.app_meta (key, value) VALUES ('sync_sweep_cursor', '{}');
--> statement-breakpoint
-- The sweep's one window across workspaces (Phase 6 WP3, docs/adr/0040). Every minute the edge
-- Worker's cron trigger looks for sync jobs whose own start missed: pending jobs past their window
-- whose Workflow instance was never started, syncing jobs whose instance may have died, and
-- approvals that should have a job and don't. Finding them crosses workspaces, which row-level
-- security forbids the app's role, so this one SECURITY DEFINER function does it, owned by the
-- tables' owner with search_path pinned and every name qualified (as migration 0013's trigger
-- function is), and answers ids and states only: no proposal, no review, no value. The sweep then
-- handles each row in its own withTenant transaction, as the session's user.
--
-- Rows, at most p_limit (capped at 500), in due-time order from the saved cursor:
-- - (workspace, user, job, 'pending'): a pending job more than 2 minutes past not_before;
-- - (workspace, user, job, 'syncing'): a job claimed more than 2 minutes ago, whose instance the
--   sweep then asks about;
-- - (workspace, user, null, 'missing'): a user with at least one approval missing its job: in a
--   sealed session, still its proposal's latest review, eligible more than 2 minutes ago but within
--   a day, with no job for its review, not loaded with a sample session (an approval before an
--   import's seal), whose record is a demo row or a row of an active connection, or, for a new
--   record, in a workspace that has the demo CRM or an active connection and had loaded or
--   connected it before the approval (connecting a CRM later syncs nothing from before).
--
-- Pin the eligibility cutoff until the end of the pass. A live instance doesn't hold up later
-- candidates, and new arrivals can't keep the sweep from returning to earlier instances.
-- p_now is the caller's clock, so tests can pin it. PUBLIC can't call it; the app's role can.
-- drizzle-kit can't express a function, so this migration is by hand (`drizzle-kit generate
-- --custom`), and `db:generate` sees no change in the schema. One statement per breakpoint: the
-- migrator runs one prepared statement per chunk.
CREATE FUNCTION public.sync_sweep_candidates(p_now timestamptz, p_limit integer)
  RETURNS TABLE (workspace_id uuid, user_id text, job_id uuid, state text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  capped integer := least(greatest(p_limit, 0), 500);
  cursor_data jsonb;
  cursor_row record;
  cutoff timestamptz;
  candidate record;
  last_due_at timestamptz;
  selected integer := 0;
BEGIN
  IF p_now IS NULL OR capped = 0 THEN RETURN; END IF;

  SELECT m.value::jsonb INTO STRICT cursor_data
    FROM public.app_meta m WHERE m.key = 'sync_sweep_cursor' FOR UPDATE;
  SELECT * INTO cursor_row FROM jsonb_to_record(cursor_data)
    AS c(cutoff timestamptz, due_at timestamptz, workspace_id uuid, user_id text, job_key text);
  cutoff := least(cursor_row.cutoff, p_now - interval '2 minutes');

  FOR candidate IN
  with due as (
    select j.workspace_id, s.user_id, j.id as job_id, j.state,
           case when j.state = 'pending' then j.not_before else j.started_at end as due_at
      from public.sync_jobs j
      join public.proposals p on p.workspace_id = j.workspace_id and p.id = j.proposal_id
      join public.sessions s on s.workspace_id = p.workspace_id and s.id = p.session_id
     where (j.state = 'pending' and j.not_before < cutoff)
        or (j.state = 'syncing' and j.started_at < cutoff)
  ),
  missing as (
    select p.workspace_id, s.user_id, null::uuid as job_id, 'missing'::text as state,
           min(p.sync_eligible_at) as due_at
      from public.proposals p
      join public.sessions s on s.workspace_id = p.workspace_id and s.id = p.session_id
      cross join lateral (
        select case
                 when jsonb_typeof(p.review -> 'target') = 'object'
                   then p.review -> 'target' ->> 'entityId'
                 when p.target ->> 'decision' = 'linked' then p.target ->> 'entityId'
               end as entity_id,
               case
                 when jsonb_typeof(p.review -> 'target') = 'object'
                   then jsonb_typeof(p.review -> 'target' -> 'entityId') = 'null'
                 else p.target ->> 'decision' = 'new'
               end as new_record,
               p.target -> 'company' ->> 'entityId' as company_id
      ) t
     where s.sealed_at is not null
       and p.status in ('approved', 'edited')
       and p.review_id is not null
       and p.sync_eligible_at < cutoff
       and p.sync_eligible_at > p_now - interval '1 day'
       and not exists (
         select 1 from public.sync_jobs j
          where j.workspace_id = p.workspace_id and j.review_id = p.review_id
       )
       and not exists (
         select 1 from public.session_events e
          where e.workspace_id = p.workspace_id and e.session_id = p.session_id
            and e.type = 'session.sealed'
            and (e.payload ->> 'by' = 'import' or substr(s.id::text, 15, 1) = '8')
            and e.seq > p.reviewed_seq
       )
       and (
         exists (
           select 1 from public.crm_entities ce
            where ce.workspace_id = p.workspace_id
              and ce.id::text = coalesce(t.entity_id, case when t.new_record then t.company_id end)
              and (not t.new_record or ce.kind = 'company')
              and ((ce.connection_id is null and ce.external_id like 'demo:%')
                   or (substr(s.id::text, 15, 1) <> '8' and exists (
                     select 1 from public.crm_connections c
                      where c.workspace_id = ce.workspace_id and c.id = ce.connection_id
                        and c.status = 'active'))))
         or (t.new_record and t.company_id is null and (
           ((substr(s.id::text, 15, 1) = '8' or not exists (
                select 1 from public.crm_connections c
                 where c.workspace_id = p.workspace_id and c.status = 'active'))
            and exists (
                select 1 from public.crm_entities ce where ce.workspace_id = p.workspace_id
                   and ce.connection_id is null and ce.external_id like 'demo:%')
            and exists (
                select 1 from public.audit_log a where a.workspace_id = p.workspace_id
                   and a.action = 'demo_crm.loaded' and a.at <= p.reviewed_at))
           or (substr(s.id::text, 15, 1) <> '8' and (
                select count(*) = 1 and min(c.created_at) <= p.reviewed_at
                  from public.crm_connections c
                 where c.workspace_id = p.workspace_id and c.status = 'active'))))
       )
     group by p.workspace_id, s.user_id
  )
  select c.*
    from (select * from due union all select * from missing) c
   where cursor_row.due_at is null
      or (c.due_at, c.workspace_id, c.user_id collate "C", coalesce(c.job_id::text, '') collate "C")
         > (cursor_row.due_at, cursor_row.workspace_id, cursor_row.user_id, cursor_row.job_key)
   order by c.due_at, c.workspace_id, c.user_id collate "C", coalesce(c.job_id::text, '') collate "C"
   -- Read one extra row to detect the end of the pass even on an exactly full page.
   limit capped + 1
  LOOP
    selected := selected + 1;
    EXIT WHEN selected > capped;
    last_due_at := candidate.due_at;
    workspace_id := candidate.workspace_id;
    user_id := candidate.user_id;
    job_id := candidate.job_id;
    state := candidate.state;
    RETURN NEXT;
  END LOOP;

  UPDATE public.app_meta m
     SET value = CASE WHEN selected <= capped THEN '{}'
                  ELSE jsonb_build_object('cutoff', cutoff, 'due_at', last_due_at,
                    'workspace_id', workspace_id, 'user_id', user_id,
                    'job_key', coalesce(job_id::text, ''))::text END,
         updated_at = now()
   WHERE m.key = 'sync_sweep_cursor';
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.sync_sweep_candidates(timestamptz, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.sync_sweep_candidates(timestamptz, integer) TO earshot_app;
