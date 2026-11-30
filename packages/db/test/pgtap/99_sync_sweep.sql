-- Migration 0021 (Phase 6 WP3, docs/adr/0040): the sweep's one SECURITY DEFINER function. It finds
-- due and stuck jobs, and users with approvals missing their jobs, across workspaces, and answers
-- only ids and states; PUBLIC can't call it, the app's role can. The catalog first, as the owner;
-- then as workspace A's app role, which sees B's job only through the function.
begin;
select plan(18);

-- The function and its private cursor (7)
select has_function('public', 'sync_sweep_candidates', array['timestamp with time zone', 'integer'],
  'sync_sweep_candidates(timestamptz, integer) exists');
select is_definer('public', 'sync_sweep_candidates', array['timestamp with time zone', 'integer'],
  'it runs as its owner, so row-level security doesn''t hide other workspaces'' jobs from it');
select is((select proconfig from pg_proc where proname = 'sync_sweep_candidates'),
  array['search_path=pg_catalog, pg_temp'],
  'its search_path is pinned, so a caller''s schema can''t shadow a name in it');
select function_privs_are('public', 'sync_sweep_candidates',
  array['timestamp with time zone', 'integer'], 'public', array[]::text[],
  'PUBLIC can''t call it');
select function_privs_are('public', 'sync_sweep_candidates',
  array['timestamp with time zone', 'integer'], 'earshot_app', array['EXECUTE'],
  'the app''s role can call it');
select is((select proretset from pg_proc where proname = 'sync_sweep_candidates'), true,
  'it returns a set of rows');
select table_privs_are('public', 'app_meta', 'earshot_app', array[]::text[],
  'the app can neither read nor set the cursor directly');

-- As workspace A's app role (11)
set local role earshot_app;
select set_config('app.user_id', 'user-a', true),
       set_config('app.workspace_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);

select results_eq(
  $$select workspace_id::text, user_id, job_id::text, state
      from sync_sweep_candidates('2026-11-10T19:30:00Z', 100)$$,
  $$values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'user-a', 'a0000000-0000-4000-8000-000000000008', 'pending'),
           ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'user-b', 'b0000000-0000-4000-8000-000000000008', 'pending')$$,
  'both workspaces'' pending jobs, more than 2 minutes past their windows, with their sessions'' users');
select is_empty($$select from sync_jobs where workspace_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'$$,
  'while A''s own reads of sync_jobs still see none of B''s');
select is((select proargnames from pg_proc where proname = 'sync_sweep_candidates'),
  array['p_now', 'p_limit', 'workspace_id', 'user_id', 'job_id', 'state'],
  'its two arguments, then exactly the four columns it answers: ids and a state');
select results_eq(
  $$select array_agg(key order by key) from (
      select jsonb_object_keys(to_jsonb(c)) as key
        from sync_sweep_candidates('2026-11-10T19:30:00Z', 1) c) k$$,
  $$values (array['job_id', 'state', 'user_id', 'workspace_id'])$$,
  'each row holds exactly its workspace, user, job, and state');
select is_empty($$select from sync_sweep_candidates('2026-11-10T19:17:00Z', 100)$$,
  'a job within 2 minutes of its window isn''t due yet');
select is((select count(*)::int from sync_sweep_candidates('2026-11-10T19:30:00Z', 1)), 1,
  'at most the limit');
select is((select count(*)::int from sync_sweep_candidates('2026-11-10T19:30:00Z', -5)), 0,
  'a negative limit answers nothing');

-- A's job claimed long ago (stuck), B's synced (settled)
reset role;
update sync_jobs set state = 'syncing', started_at = '2026-11-10T19:17:00Z'
 where id = 'a0000000-0000-4000-8000-000000000008';
update sync_jobs set state = 'synced', finished_at = '2026-11-10T19:17:30Z'
 where id = 'b0000000-0000-4000-8000-000000000008';
set local role earshot_app;
select results_eq(
  $$select job_id::text, state from sync_sweep_candidates('2026-11-10T19:30:00Z', 100)$$,
  $$values ('a0000000-0000-4000-8000-000000000008', 'syncing')$$,
  'a job claimed more than 2 minutes ago is stuck; a synced one is neither due nor stuck');

-- A sealed approval of a connection's record, with no job for its review: missing
reset role;
update sessions set sealed_at = '2026-11-15T18:00:00Z'
 where id = 'a0000000-0000-4000-8000-000000000004';
update proposals
   set status = 'approved',
       review_id = 'a0000000-0000-4000-8000-0000000007e2',
       reviewed_seq = 0,
       reviewed_at = '2026-11-15T18:05:00Z',
       sync_eligible_at = '2026-11-15T18:05:30Z',
       review = '{"target": null}',
       target = '{"decision": "linked", "entityId": "a0000000-0000-4000-8000-000000000003"}'
 where id = 'a0000000-0000-4000-8000-000000000007';
set local role earshot_app;
select results_eq(
  $$select workspace_id::text, user_id, job_id, state
      from sync_sweep_candidates('2026-11-15T18:20:00Z', 100) where state = 'missing'$$,
  $$values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'user-a', null::uuid, 'missing')$$,
  'a user with an approval missing its job, by workspace and user only');
select is_empty(
  $$select from sync_sweep_candidates('2026-11-17T18:20:00Z', 100) where state = 'missing'$$,
  'an approval eligible more than a day ago is left alone');

reset role;
update crm_connections set status = 'disconnected'
 where id = 'a0000000-0000-4000-8000-000000000002';
set local role earshot_app;
select is_empty(
  $$select from sync_sweep_candidates('2026-11-15T18:20:00Z', 100) where state = 'missing'$$,
  'an approval of a record whose connection isn''t active gets no job');

select * from finish();
rollback;
