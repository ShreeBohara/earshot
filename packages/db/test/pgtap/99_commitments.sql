-- Migration 0025 (Phase 7 WP4, docs/adr/0059): the commitment ledger's rows stay inside their
-- workspace, name a debrief and a proposal of it, one row per proposal, and keep their own rules.
-- As workspace A, through row-level security, as the projection and the status route write; then
-- as the owner, for what deleting a record or a debrief does.
begin;
select plan(13);

set local role earshot_app;
select set_config('app.user_id', 'user-a', true),
       set_config('app.workspace_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);

-- Two more commitment proposals of A's, for the rows below.
insert into proposals (id, workspace_id, session_id, type, fields) values
  ('a0000000-0000-4000-8000-0000000000f7', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'a0000000-0000-4000-8000-000000000004', 'commitment', '{}'),
  ('a0000000-0000-4000-8000-0000000000f8', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'a0000000-0000-4000-8000-000000000004', 'commitment', '{}');

-- One row per proposal (2)
select lives_ok($$insert into commitments (workspace_id, session_id, proposal_id, owner,
                                            owner_source, text, due_date, entity_id, said_at)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a0000000-0000-4000-8000-000000000004',
          'a0000000-0000-4000-8000-0000000000f7', 'rep', 'assumed', 'Send the deck',
          '2026-12-04', 'a0000000-0000-4000-8000-000000000003', now())$$,
  'A files a commitment of its own proposal, on its own record');
select throws_ok($$insert into commitments (workspace_id, session_id, proposal_id, owner,
                                             owner_source, text, said_at)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a0000000-0000-4000-8000-000000000004',
          'a0000000-0000-4000-8000-0000000000f7', 'rep', 'said', 'Send the deck twice', now())$$,
  '23505', null, 'a proposal makes one row, never two');

-- Inside the workspace: a row can't name B's debrief, proposal, or record (3)
select throws_ok($$insert into commitments (workspace_id, session_id, proposal_id, owner,
                                             owner_source, text, said_at)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'b0000000-0000-4000-8000-000000000004',
          'a0000000-0000-4000-8000-0000000000f8', 'rep', 'said', 'Send the deck', now())$$,
  '23503', null, 'A can''t file a commitment on B''s debrief');
select throws_ok($$insert into commitments (workspace_id, session_id, proposal_id, owner,
                                             owner_source, text, said_at)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a0000000-0000-4000-8000-000000000004',
          'b0000000-0000-4000-8000-000000000007', 'rep', 'said', 'Send the deck', now())$$,
  '23503', null, 'A can''t file a commitment from B''s proposal');
select throws_ok($$update commitments set entity_id = 'b0000000-0000-4000-8000-000000000003'
  where proposal_id = 'a0000000-0000-4000-8000-0000000000f7'$$,
  '23503', null, 'A can''t file its commitment on B''s record');

-- The table's own rules (4)
select throws_ok($$update commitments set owner_source = 'guessed'
  where proposal_id = 'a0000000-0000-4000-8000-0000000000f7'$$,
  '23514', null, 'an owner is said, assumed, or set, nothing else');
select throws_ok($$update commitments set status = 'done'
  where proposal_id = 'a0000000-0000-4000-8000-0000000000f7'$$,
  '23514', null, 'a status is open, kept, missed, or cancelled, nothing else');
select throws_ok($$update commitments set status = 'kept', status_changed_at = now()
  where proposal_id = 'a0000000-0000-4000-8000-0000000000f7'$$,
  '23514', null, 'a status change says who made it');
select lives_ok($$update commitments
  set status = 'kept', status_changed_at = now(), status_changed_by = 'user-a'
  where proposal_id = 'a0000000-0000-4000-8000-0000000000f7'$$,
  'the rep marks it kept, saying when and who');

-- B's rows stay invisible and untouched (1)
select is_empty($$update commitments set status = 'cancelled'
  where workspace_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' returning id$$,
  'A can''t change B''s commitments, even named by workspace');

-- As the owner: deleting the record clears it and keeps the row; deleting the debrief, or the
-- proposal, takes the row with it (3)
reset role;
delete from crm_entities where id = 'a0000000-0000-4000-8000-000000000003';
select results_eq($$select entity_id, workspace_id from commitments
  where proposal_id = 'a0000000-0000-4000-8000-0000000000f7'$$,
  $$values (null::uuid, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid)$$,
  'deleting a record clears the commitment''s, and keeps its workspace');
delete from proposals where id = 'a0000000-0000-4000-8000-0000000000f7';
select is_empty($$select from commitments
  where proposal_id = 'a0000000-0000-4000-8000-0000000000f7'$$,
  'deleting its proposal deletes the row');
delete from sessions where id = 'b0000000-0000-4000-8000-000000000004';
select is_empty($$select from commitments where workspace_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'$$,
  'deleting a debrief deletes its commitments');

select * from finish();
rollback;
