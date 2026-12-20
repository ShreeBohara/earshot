-- Migration 0026 (Phase 7 WP5a, docs/adr/0060): a calendar and its meetings are one member's
-- alone, inside their workspace; an address is sealed or absent; deleting a calendar deletes its
-- meetings; and the cron's function names due addresses and nothing else. A second member of A's,
-- with a calendar of their own, shows the owner policy at work inside one workspace.
begin;
select plan(18);

insert into "user" (id, name, email) values ('user-a2', 'Ari Ames', 'ari@a.test');
insert into workspace_members (workspace_id, user_id, role)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'user-a2', 'owner');
insert into calendar_feeds (id, workspace_id, user_id, kind, hint, sync_due_at) values
  ('a0000000-0000-4000-8000-0000000000c1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'user-a2',
   'ics_upload', 'ari.ics', '2026-11-16T09:00:00Z');
insert into calendar_events (id, workspace_id, user_id, feed_id, uid, starts_at, ends_at, title,
                             attendees) values
  ('a0000000-0000-4000-8000-0000000000c2', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'user-a2',
   'a0000000-0000-4000-8000-0000000000c1', 'ari-1@a.test', '2026-11-18T10:00:00Z',
   '2026-11-18T11:00:00Z', 'Ari''s meeting', '[]');
update calendar_feeds set sync_due_at = '2026-11-16T10:00:00Z'
  where id = 'a0000000-0000-4000-8000-000000000016';

set local role earshot_app;
select set_config('app.user_id', 'user-a', true),
       set_config('app.workspace_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);

-- A colleague's calendar is out of sight and reach (6)
select results_eq('select id from calendar_feeds',
  $$values ('a0000000-0000-4000-8000-000000000016'::uuid)$$,
  'a member sees only their own calendars, not a colleague''s in the same workspace');
select results_eq('select id from calendar_events',
  $$values ('a0000000-0000-4000-8000-000000000017'::uuid)$$,
  'a member sees only their own meetings');
select throws_ok($$insert into calendar_feeds (workspace_id, user_id, kind, hint)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'user-a2', 'ics_upload', 'mine.ics')$$,
  '42501', 'new row violates row-level security policy "owner_rows" for table "calendar_feeds"',
  'a member can''t add a calendar in a colleague''s name');
select throws_ok($$insert into calendar_events (workspace_id, user_id, feed_id, uid, starts_at,
                                                ends_at, title, attendees)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'user-a2',
          'a0000000-0000-4000-8000-0000000000c1', 'planted@a.test', now(), now(), 'x', '[]')$$,
  '42501', 'new row violates row-level security policy "owner_rows" for table "calendar_events"',
  'a member can''t add a meeting to a colleague''s calendar');
select is_empty($$update calendar_feeds set hint = 'taken.ics'
  where id = 'a0000000-0000-4000-8000-0000000000c1' returning id$$,
  'a member can''t change a colleague''s calendar');
select is_empty($$delete from calendar_events
  where id = 'a0000000-0000-4000-8000-0000000000c2' returning id$$,
  'a member can''t delete a colleague''s meeting');

-- A meeting stays in its own workspace and calendar (2)
select throws_ok($$insert into calendar_events (workspace_id, user_id, feed_id, uid, starts_at,
                                                ends_at, title, attendees)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'user-a',
          'b0000000-0000-4000-8000-000000000016', 'cross@a.test', now(), now(), 'x', '[]')$$,
  '23503', null, 'a meeting can''t name a calendar in another workspace');
select throws_ok($$insert into calendar_events (workspace_id, user_id, feed_id, uid, starts_at,
                                                ends_at, title, attendees)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'user-a',
          'a0000000-0000-4000-8000-000000000016', 'a-renewal@a.test',
          '2026-11-17T15:00:00Z', '2026-11-17T15:30:00Z', 'Again', '[]')$$,
  '23505', null, 'an occurrence is one row per calendar, uid, and recurrence id');

-- The table's own rules (5)
select throws_ok($$insert into calendar_feeds (workspace_id, user_id, kind, hint)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'user-a', 'ics_url', 'calendar.a.test')$$,
  '23514', null, 'an address is held sealed: no address calendar without its ciphertext');
select throws_ok($$insert into calendar_feeds (workspace_id, user_id, kind, hint, ciphertext, iv,
                                               wrapped_dek, dek_iv)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'user-a', 'ics_upload', 'up.ics',
          '\x01', '\x02', '\x03', '\x04')$$,
  '23514', null, 'an upload holds no address');
select lives_ok($$insert into calendar_feeds (workspace_id, user_id, kind, hint)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'user-a', 'ics_upload', 'up.ics')$$,
  'a member uploads a file');
select throws_ok($$insert into calendar_feeds (workspace_id, user_id, kind, hint)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'user-a', 'ics_upload', 'again.ics')$$,
  '23505', null, 'one upload per member: another replaces its meetings instead');
select throws_ok($$update calendar_feeds set last_error = 'the server said: go away'
  where id = 'a0000000-0000-4000-8000-000000000016'$$,
  '23514', null, 'a failure is a fixed code, never the provider''s words');

-- Deleting a calendar deletes its meetings (1)
delete from calendar_feeds where id = 'a0000000-0000-4000-8000-000000000016';
select is_empty($$select from calendar_events where feed_id = 'a0000000-0000-4000-8000-000000000016'$$,
  'removing a calendar removes its meetings');

-- The cron's function (4)
reset role;
insert into calendar_feeds (id, workspace_id, user_id, kind, hint, ciphertext, iv, wrapped_dek,
                            dek_iv, sync_due_at, sync_lease_until) values
  ('b0000000-0000-4000-8000-0000000000c3', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'user-b',
   'ics_url', 'calendar.b.test', '\x01', '\x02', '\x03', '\x04', '2026-11-16T08:00:00Z', null),
  ('b0000000-0000-4000-8000-0000000000c4', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'user-b',
   'ics_url', 'leased.b.test', '\x01', '\x02', '\x03', '\x04', '2026-11-16T08:00:00Z',
   '2026-11-16T12:05:00Z'),
  ('b0000000-0000-4000-8000-0000000000c5', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'user-b',
   'ics_url', 'later.b.test', '\x01', '\x02', '\x03', '\x04', '2026-11-16T13:00:00Z', null);
set local role earshot_app;
select set_config('app.user_id', '', true), set_config('app.workspace_id', '', true);
select results_eq(
  $$select workspace_id, feed_id, user_id from public.calendar_feeds_due('2026-11-16T12:00:00Z', 5)$$,
  $$values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'::uuid, 'b0000000-0000-4000-8000-0000000000c3'::uuid,
            'user-b')$$,
  'the cron sees due, unleased addresses of every workspace, and nothing else of them');
select is(
  (select count(*)::int from public.calendar_feeds_due('2030-01-01T00:00:00Z', 1000)), 3,
  'only addresses are ever due: uploads and the sample never are');
select is(
  (select count(*)::int from public.calendar_feeds_due('2026-11-16T14:00:00Z', -1)), 0,
  'a negative limit finds nothing');
select is_empty($$select from calendar_feeds$$,
  'outside a tenant transaction, the calendars themselves stay unreadable');

select * from finish();
rollback;
