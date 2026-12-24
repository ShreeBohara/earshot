# ADR-0040: The sync outbox: sync events, `proposal.reviewed` v3, `session.started` v2, writes that can't land twice, and a job per approval that claims, checks, writes once, and records

## Status

Proposed (2026-11-25). Phase 6 WP1 built the contracts the outbox stands on: the four sync events, `proposal.reviewed` v3 and its upcaster, `session.started` v2 and its upcaster, each proposal's sync view and the statuses `synced` and `failed`, the writers' sync rules (`checkReview`'s and `checkCorrection`'s new refusals, and `checkSyncEvent`), `@earshot/crm`'s types, `CrmError`, the idempotency key and the write markers, `CrmMapping`, the retry route's request, and migration 0019. WP3 built the outbox itself: jobs made with their approvals, the job's orchestration written once over a step runner and run by `SyncWorkflow`, the engine simulator, and a development runner; the claim, the check, a step per write, the record, and the failure and conflict paths; `appendSyncEvents`; `ConnectionDO`'s limits; the sweep, with migration 0021; and the chaos test (gate G2a). WP5 adds connections (their schemas, mappings, and credentials), WP9 Retry's route and the inbox's sync states, and WP15 amends ADR-0020 (the new event types), ADR-0032 (the sync rule, enforced), and ADR-0024 (drafted at the end of this ADR). Still to check on the first deploy, which waits for the maintainer's accounts and secrets: everything under "What only a deploy can show" below.

Amended on December 23, 2026: the sweep no longer runs every minute whether or not anybody is there. It's part of the checks `WatchDO` makes while somebody is using Earshot, and the cron runs it every hour. [ADR-0075](0075-let-the-database-sleep.md)

## Context and problem

Phase 6 writes approved proposals to real CRMs (HubSpot, Twenty, Attio) and the demo CRM. Phase 5 left the boundary ready (ADR-0032): every approval records `syncEligibleAt`, only sealed sessions sync, and `sync_jobs` exists but nothing writes it. Before the outbox can be built, several things have to be settled in contracts every later package reads:

- **The record.** Phase 2's status columns reserve `synced` and `failed`, but nothing says where a sync's result lives. If job state lived only in Postgres, the session's log would say "approved" forever, replay and export wouldn't see the sync, and the inbox would join two sources.
- **The point of no return.** Undo is a later review (ADR-0032). Once a CRM write may be under way, an undo can't take it back: Earshot can't unwrite a CRM change. Some event has to mark that moment, and every writer has to refuse a reopen after it, not just the page.
- **Conflicts.** When the CRM's value moved after the rep looked, the record was deleted, or the person already exists, the card has to come back. Phase 5 decided status means "the latest decision" (decision 15): a later flag reopens an approval through a system review. A conflict should do the same.
- **The rep's time zone.** `start` has carried the rep's IANA zone since Phase 3, but `SessionDO` kept it only in its own store, which is gone after the seal. A task's due time and a meeting's start are read in it.
- **Writes that can't land twice.** Workflows retry a step until it succeeds, so a CRM call can commit and then run again, and no CRM checked offers an idempotency key. Each write needs a stable marker the adapter can find its first try by.
- **Stored events keep loading** (ADR-0020), in every runtime that reads them: the edge Worker, the web Worker, the browser, Node, and the lab.

WP3 then had to build the outbox on those contracts:

- **Nothing lost, nothing doubled.** An approval that committed must sync, once, though Workflows retry steps, instances restart mid-step, starts get lost or repeated, and two sweeps can run at once.
- **One orchestration, three places.** The edge Worker runs jobs as Cloudflare Workflows; the tests need a deterministic engine to inject faults into; and zero-setup `next dev` keeps Postgres as PGlite inside the web app's process, which the edge Worker can't reach.
- **Row-level security** confines the app's role to one workspace a transaction, and a sweep has to find stuck jobs in every workspace.
- **Credentials and limits.** Every call to one CRM account shares one budget, and a token mustn't reach a Workflow's state, which Cloudflare keeps for days.

## Considered options

- **Sync results:** **four events in the session's log, appended after the seal under the session's lock (chosen)**; job state in Postgres only.
- **The point of no return:** **`proposal.sync_started`, with the rule in `checkReview`, which every writer runs (chosen)**; hiding Undo in the page.
- **Conflicts:** **a system reopen in `proposal.reviewed` v3, with `reason: "conflict"`, written by a third origin, `sync`, right after `proposal.sync_conflicted` (chosen)**; the conflict event reopening the proposal by itself; reusing `reason: "flagged"`.
- **The time zone:** **`session.started` v2, with a v1 → v2 upcaster that sets null (chosen)**; a column the edge Worker fills at the flush, outside the log; reading `SessionDO`'s store after the seal.
- **The zone's check in the contract:** **its shape and length, with `Intl` checked where `start` arrives (chosen)**; `Intl` in the event contract.
- **Where the sync's rules live:** **pure modules in `@earshot/events`, beside the review rules (chosen)**; each writer's own checks.
- **A write's marker:** **`es_` and 20 base32 characters of SHA-256 of the job's key and the write's index (chosen)**; search, then create; a random id per write.
- **A record's link in a sync event:** **an `http` or `https` URL, by pattern (chosen; a review fix)**; `z.url()`, as the spec wrote it.
- **Where the job's orchestration lives (WP3):** **`@earshot/crm/outbox`, pure and Worker-safe, over a step runner and a store interface that Postgres (`@earshot/db`) and a world in memory (`@earshot/crm/testing`) implement (chosen)**; inside the Workflow class (no engine simulator, no development runner); in `@earshot/db` over raw transactions (workerd's tests can't reach Postgres, and the thousand-job chaos runs would be PGlite-slow).
- **How a failure crosses a step's boundary:** **a fault encoded in the error's message, ids and codes only (chosen)**, since Workflows keep a failed step's name and message alone; a step that returns its failure as a result (Workflows wouldn't fail the step, and the brief wants `NonRetryableError`).
- **Live values at a conflict:** **`check` hands over field names, and `conflict` reads the values again (chosen)**; values in `check`'s result (a CRM's values, emails and phones among them, kept in Workflow state for days).
- **Finding stuck jobs across workspaces:** **one `SECURITY DEFINER` function answering ids and states (chosen)**; a role that bypasses row-level security; a cross-workspace view.
- **Retries per kind:** **one config per step (8 retries, a delay read from the error), with each kind's own limit applied by the step from its attempt number (chosen)**; a step per retry; Workflows' defaults for every kind.
- **Failing closed without a signing key:** **nothing starts, and a claim waits with its job `pending` (chosen)**; failing the job (a key fixed later would leave approvals failed); writing to the CRM and auditing later.

## Decision

### Events

**The sync's own events** (`packages/core/src/contracts/events/proposal-sync.ts`), all v1. Each names its proposal (`proposalId`), the job (`jobId`), the approval it syncs (`reviewId`, the proposal's latest review when the job starts), the attempt (1 to 20; a Retry starts the next under the same key), and the CRM (`provider`: `hubspot`, `twenty`, `attio`, or `demo`). The spec's field list left `proposalId` out; it was added at review, for consistency with every other `proposal.*` event, so a reader of one event, its audit row, or an export can tell what it's about without folding the log.

| Event | Adds |
|---|---|
| `proposal.sync_started` | The connection (null for the demo CRM), the mapping version and its SHA-256 (null where there's none), and whether "Sync now" skipped the window |
| `proposal.synced` | What each write did, 1 to 8 records (`{ write, op, ref }`; `op` is `created`, `updated`, or `found`, a retry finding its first try), and how many associations it made |
| `proposal.sync_failed` | The error kind (`SyncErrorKind`), the CRM's code (never its message), the field a refused or unmapped value names, what landed first, and whether Retry is offered |
| `proposal.sync_conflicted` | Why: `moved` (with each field's value as seen and as live), `gone`, or `duplicate` (with the record that already holds the person) |

A record is an `ExternalRef`: its object (`company`, `contact`, `deal`, `note`, `task`, or `meeting`), its id in the CRM, and its link in the CRM's app, or null. **The link is `http` or `https` only** (`CrmRecordUrl`), a host with no spaces or credentials, at most 2,048 characters. This is a review fix: the spec's `z.url()` takes any scheme, `javascript:` and `data:` among them, and WP9 will render the link. It's a pattern on a plain string rather than `z.url()` with a protocol option, so the JSON Schema export carries the rule: Pydantic drops a pattern and a length on a `format: uri` string, and the lab would have accepted what Zod refuses. `http` is for a self-hosted Twenty on `localhost`, in development and in the `crm` CI job.

**`proposal.reviewed` v3** is v2 with one more reopen reason, `conflict`. v2's exports are frozen; a v2 → v3 upcaster changes nothing but the version. Every writer writes v3: `SessionDO` (the tray's reviews, policy approvals, reopens after a flag), the web Worker's review writer, the voice package's in-memory `SessionDO`, and the pilot's local log. The pilot folds its reviews at v3 but keeps v2 payloads in its results file, as its pre-registration names them (ADR-0039): a person's review has v2's shape. `ReviewInput`, what a person sends, derives from v3 and still reopens only to undo.

**`session.started` v2** is v1 plus `timeZone`: the IANA zone `start` sent, or null, which readers take as UTC. A v1 → v2 upcaster sets null. `SessionDO` writes v2. The contract checks the zone's shape and length (`TimeZoneName`), not `Intl`: `start` is still checked against `Intl` when it arrives, but a stored event must load in every runtime, whatever time zone data it ships, and the lab's model then checks exactly what Zod does.

All six new payloads are registered in `eventPayloadContracts`, exported to JSON Schema and Pydantic, and covered by parity fixtures in Vitest and pytest. A registry built without either new upcaster fails when it loads.

### The sync view and statuses

- **`ProposalView.sync`** is the proposal's latest attempt, or null: its job, review, attempt, CRM, and the time of its latest event, and its state. `syncing` from the start; then `synced`, with the records; `failed`, with the failure (kind, code, field, what landed, whether it's retryable); or `conflicted`, with the cause, the fields, and the existing record. The next attempt, a Retry's or a later approval's, takes its place. In TypeScript it's a union by state, so `error` narrows with it.
- **Statuses.** `proposal.synced` sets `synced` and `proposal.sync_failed` sets `failed`. A later start (a Retry) sets the review's decision again. A conflict changes no status: the system reopen after it returns the proposal to `proposed`.
- **What fails the fold,** as writer bugs, like the review checks: a sync event for a proposal the log doesn't have; a start for a superseded proposal, or for a review that isn't its proposal's latest, approving or editing; a result without a start on its proposal; two results for one attempt; a result that names another review or CRM than its start.
- **Waiting and canceled jobs aren't events.** They're `sync_jobs` rows (WP3), which the inbox reads beside the view.
- **`sessionProjection`** gains `timeZone`.
- **The demo session.** `demo-session.jsonl` is byte for byte unchanged and replays. Its committed projections were regenerated on purpose: the session gained `"timeZone": null`, and each proposal `"sync": null`.

### The writers' rules

**`checkReview`** (`review-rules.ts`):

- Nothing reopens a proposal while it's syncing (`syncing`) or once it synced (`synced`), whoever writes the reopen.
- A third origin, `sync`, writes only a system reopen with `reason: "conflict"`, and only for a proposal whose latest attempt conflicted for its latest review (`no_conflict` otherwise). The outbox checks it against the proposals as they stand once its `proposal.sync_conflicted` is folded in, since it appends both in one transaction. A client never writes a system review (`machine_only`), and `SessionDO` never writes a conflict reopen.
- Approvals, edits, and rejections still need `proposed`, so `synced` and `failed` refuse them (`not_proposed`). After a failure, the rep undoes the approval, then edits and approves again, which makes a new job.

**`checkCorrection`** refuses a proposal that's syncing or synced (`syncing`, `synced`).

**`checkSyncEvent(proposals, session, event)`** (`sync-rules.ts`), for the outbox's own events:

1. Every sync event needs a sealed session (`unsealed`).
2. Shape rules the schema can't carry (`malformed`): a start names a connection exactly when its CRM isn't the demo CRM; a success names each planned write once; a failure names a field only for a refused value or an unreadable plan (`validation`, `unmapped`, `unsupported`), and carries a code shaped like one (`VALIDATION_ERROR`, `invalid_grant`), never a message; a conflict lists fields exactly when its cause is `moved`, and names an existing record only when it's `duplicate`.
3. Every sync event names a proposal the session has (`unknown_proposal`).
4. A start needs nothing superseding its proposal (`superseded`), its review to be the proposal's latest (`not_latest`), approving or editing (`not_approved`), and no attempt syncing (`syncing`). If the proposal's last attempt was the same job's, that attempt must have failed retryably, and the new attempt must be later (`not_retryable`); a sweep that failed an attempt before its claim leaves a gap in the numbers, which is fine. A job syncs one review to one CRM, and a review syncs through one job (`malformed`).
5. A result needs the attempt syncing its proposal (`unknown_attempt`), no result for it yet (`settled`), and its start's review and CRM (`malformed`).

On success it answers with the proposal, for the writer's audit rows. The web review and correction routes and the pilot's log read the new refusals `syncing` and `synced` as stale, as they read `not_proposed`.

### The adapter SDK's types and the markers (`@earshot/crm`)

A new internal package, pure TypeScript compiled with ES2023 and the WebWorker library's Web APIs (fetch's `Request` and `Response`, WebCrypto, `TextEncoder`), with no DOM and no Node types, since the edge Worker will import it.

- **Types** (§4.2): `Capabilities`, `PlanInput`, `PlanResult`, `WritePlan`, `LiveCheck`, `PlannedWrite`, `CrmAdapter`, `CrmContext`, and what they name (`MirrorRef`, `CrmSchema` with its stages, owners, association types, and properties, `CrmValue`, `RequestPreview`, `RenderContext`, `ConnectionInfo`, `CrmRecord`, `WriteOutcome`, `ChangeCursor`, `ChangePage`). `PlanInput` also carries the plan's markers, made by the caller: WebCrypto's digest is asynchronous and `plan()` isn't.
- **`CrmError`**, with `kind` (`SyncErrorKind` from `@earshot/core`), `retryable` (by default only `rate_limited` and `transient`), `retryAfterMs`, `status`, `code`, and `field`. Its message is the adapter's own fixed words, never the CRM's message or a credential.
- **`idempotencyKey(proposalId, reviewId)`**: lowercase hex SHA-256 of `earshot.sync.v1:`, the proposal's id, `:`, and the review's id, each lowercased first. Both ids are random UUIDs, so a key, unique across workspaces, reveals nothing about another workspace's jobs.
- **`marker(key, index)`**: `es_` and the first 20 characters of the lowercase RFC 4648 base32, without padding, of SHA-256 of the key, `:`, and the write's index. That's 100 bits (the spec says 103), in lower case letters and digits, safe in any field or URL.

Both are tested against vectors made outside this code with Python's `hashlib` and `base64`.

### Other contracts

- **`CrmMapping`** (`contracts/crm-mapping.ts`), exactly §4.9's shape: a connection's stages with the words a rep might say, the pipeline for new deals, reps' CRM owners, and where commitments and meetings land. Stored by WP5 in `crm_mappings`.
- **`SyncRouteRequest`** (`contracts/sync-route.ts`): the retry route's body, `{ attempt }`, the attempt the page saw fail, 1 to 20, so a double click can't start two retries. Unlike the other routes' requests it's exported to JSON Schema: it holds no string, so it needs no key check that JSON Schema can't carry.

### Storage: migration 0019

- **`sync_jobs`**, which nothing had written, shaped for the outbox: the review it syncs, its connection (null for the demo CRM), the attempt (1 to 20, default 1), `not_before` (the review's `syncEligibleAt`), the mapping version, the error kind, `records` (jsonb, default `[]`), and when the attempt started and finished, with the sweep's index on `(workspace_id, state, not_before)`. `status` is renamed `state` and checked (`pending`, `syncing`, `synced`, `failed`, `conflicted`, `canceled`). Where the spec was silent: `adapter` became `provider` (checked), and `attempts` became `attempt`; `external_id` went, since a job's writes can make up to eight records; `last_error` stays for a fixed code (the CRM's code, or a claim's reason for a cancel), checked to a code's shape so a CRM's message can't land there; the idempotency key is checked to 64 hex digits. `connection_id` has no foreign key yet: what a disconnect does to a connection's jobs is WP5's to decide.
- **`proposals`** gains `sync` (the view) and `sync_state` (checked), which `rebuildProjections` writes with the new statuses; a proposal's `updated_at` follows its latest review or sync event.
- **`sessions`** gains `time_zone`, checked to an IANA name's shape, which `rebuildProjections` writes.
- **`audit_checkpoints.request`** accepts `sync`.
- Row-level security and grants are unchanged. drizzle-kit generated the migration, with the three renames answered at its prompts; one statement is by hand, the `attempt` column's new default, which drizzle-kit drops when it renames a column.

### The outbox (WP3)

#### One orchestration, three runners

The job's run (`runSyncJob` in `@earshot/crm/outbox`) is plain functions over two interfaces:

- **`StepRunner`**: `do(name, config, fn)` and `sleepUntil(name, at)`, with Workflows' semantics. A finished step's result is kept by name and never runs again; a step that throws is retried by its config, with its attempt number; a fault that isn't retried fails it at once; a step whose retries ran out throws out of `do`, where the run catches it.
- **`SyncIO`**: transactions as the session's user (`withTenant`, each a `SyncStore`: the job, the log, `appendSyncEvents`, the job's row, the mirror, the workspace's CRMs, a connection, the demo CRM's store, and the sweep's missed approvals), and a read-only transaction for the job's load; the adapter for a CRM; a connection's `fetch`; the audit signer; the clock; ids.

Three runners use it:

- **`SyncWorkflow`** (`apps/edge/src/sync/workflow.ts`), adapting Workflows' `step`: each config (retries with a delay function that reads the error, so a 429's `Retry-After` is honored; a 2-minute timeout per attempt of a step that calls a CRM), `ctx.attempt`, a non-retryable fault thrown as `NonRetryableError` (which keeps its default name: Workflows know it by its name, and the fault rides in the message), and a database pool per step, opened at the step's first transaction and ended when the step ends (ADR-0018). Params are `{ jobId, workspaceId, attempt }`, checked again, and nothing else; the instance id is `sync-<jobId>-<attempt>`.
- **The engine simulator** (`WorkflowEngine` in `@earshot/crm/testing`): Workflows' semantics in memory, deterministic by seed. Every run and every other task (a sweep, an undo) runs alone until it parks (at a step's boundary, before a transaction, before a CRM call), and the next is drawn from the seed among those ready, so jobs interleave only where a deployment could and a schedule replays exactly. It restarts instances at step boundaries and mid-step (after a step's work, before its result is kept), times attempts out after their work, refuses a second instance with the same id, and sleeps on a fake clock. `MemorySyncWorld` is the outbox's world in memory, with the same rules as Postgres's (`checkSyncAppend`, `prepareAppend`'s checks, one audit row an event, a signed checkpoint an append, and an audit chain hashed in form 1, so an export of it verifies with `verifyAuditExport`).
- **The development runner** (`apps/web/lib/sync/dev-runner.ts`, over `LocalSyncRunner`): under `next dev` with no `DATABASE_URL`, the web app runs each job in process after the commit that made it, on the same Postgres world (`postgresSyncIO`) with the demo adapter, real timers for the window, at most 2 retries a step and waits of at most 1 s, and each instance id once a process. WP9's end-to-end tests rely on it.

#### Jobs

- **`insertSyncJobs(tx, items)`** (`@earshot/db`): one row per approval, `ON CONFLICT (idempotency_key) DO NOTHING`, `pending` at attempt 1, `not_before` the review's `syncEligibleAt`, with its review, CRM, and connection. It answers the params of the jobs it made.
- **Which approvals** (`syncJobItems`, shared by every store): a proposal whose latest review approves or edits, eligible to sync, nothing superseding it, not synced or failed. The record it writes to is the review's choice, else the proposal's link, else a new record. A job is made only when that record is a demo row (no connection, `demo:`) or a row of the workspace's active connection (provider and connection from the row), or, for a new record, when the workspace has an active connection (it goes there) or the demo CRM loaded (decision 2, §4.8). Connections arrive with WP5, so only demo jobs are made now, but a connection's rows already work.
- **Where they're made**, in the transaction that makes the approval eligible: the flush, when an append writes `session.sealed` (`insertSealSyncJobs`, before its audit rows); the web Worker's review writer (`writeSessionReviews`), for each approval or edit it appends after the seal, answered in its outcome as `jobs`; the repair path's seal (`sealSessionLog`), whose jobs the sweep starts, since the repair path asks nothing of the edge Worker after it; and the sweep, for an approval that has none. A sample session's own approvals never get jobs: the import doesn't make them, and the sweep leaves an approval before an import's seal alone, so loading samples syncs nothing until the rep approves a card.

#### Starting, retrying, sweeping

- **After the commit,** the review route starts its jobs with `after()`, never failing the request: `env.EDGE.dispatchSync(jobs)`, or the development runner under zero-setup `next dev`. An edge Worker that doesn't answer leaves them to the sweep. The flush consumer starts every job the session still has `pending` once the seal's message is confirmed, also on a redelivery, so a start that was lost happens then; a start that fails retries the message, as its other failures do.
- **`dispatchSync(jobs)`** on the edge Worker's default entrypoint takes each job's params, `{ jobId, workspaceId, attempt }`, rather than bare ids: the edge Worker can't read a job across workspaces to find its workspace and attempt. At most 100 a call, checked to exactly those keys (a bad argument is answered, `too_many` or `invalid_job`, not thrown). It uses `SYNC.createBatch` and counts code 10405 (already exists) as started.
- **`retrySync(job)`**, for WP9's `POST /api/sync/:jobId/retry`: `job.attempt` is the attempt the caller saw fail (`SyncRouteRequest`'s). It reads the job and starts `sync-<jobId>-<attempt + 1>` only for a `failed` job at that attempt whose failure offers Retry, answering `not_found`, `stale`, `not_retryable`, or `unavailable` otherwise. The new attempt's claim checks it all again under the session's lock; a double click starts one instance.
- **Which failures offer Retry:** every kind but `validation`, `unmapped`, and `unsupported`, which the same plan would fail again (the rep undoes, edits, and approves, which makes a new job). `auth` and `forbidden` are retryable after reconnecting; `unknown` too.
- **The sweep** (`sweepSync`; `scheduled()`, `* * * * *`): migration 0021's candidates, at most 100 a run (target), each handled in its own transaction as its session's user. A `pending` job more than 2 minutes past `not_before` whose instance doesn't exist is started. A job claimed more than 2 minutes ago is asked about: an instance that errored, ended, or vanished without a result fails the job (`unknown`, code `instance_lost`, retryable) with `proposal.sync_failed` in the log (nothing landed that the sweep knows of; a Retry's `reconcile` finds anything that did), its audit row, and a checkpoint; a `pending` job whose instance errored or ended without claiming is failed in its row alone (`instance_errored`, `instance_ended`), since nothing is in its log. Approvals missing their jobs get them, and they're started. Two sweeps at once are harmless: an instance id can't start twice, and every change to a job is checked against its state and attempt under the session's lock.

#### The steps (§4.5)

1. **`load`**, read-only (as no member of the workspace: the params don't carry the session's user, and row-level security lets the transaction read the workspace's rows, while the sessions' and audit log's policies refuse any write): the job, its session and user. It answers ids, `not_before`, and whether the window was still open, or why there's nothing to run (a job gone, settled, or at another attempt).
2. **The window:** `sleepUntil("window", not_before)` when the window was open at the load. The Workflow sleeps for the time it has left: Workflows' `sleepUntil` refuses a time already past even when it replays a finished sleep (found in workerd 1.20261110's engine), while `sleep` finds a finished sleep by its name first. Whether to sleep is in `load`'s kept result, so a replay decides the same way.
3. **`claim`**, under the session's lock, as the session's user: if the job is `pending` at this attempt (or `failed` retryably one attempt earlier, for a Retry), its review is still the proposal's latest, approving or editing, the session is sealed, nothing superseded the proposal, and the connection is active (or the demo CRM), it appends `proposal.sync_started` and sets the job `syncing`. Otherwise a `pending` job is `canceled`, with the refusal as its code (`not_latest`, `not_approved`, `superseded`, `unsealed`, `connection_inactive`), and a Retry's attempt just stops. A claim that runs again after its commit finds its own attempt syncing and goes on.
4. **`check`**: the plan, rebuilt from Postgres (pure, deterministic, with the job's mapping; markers computed first), and each live check read through the connection, one `get` a record. A refusal from `plan()` fails the job (`unmapped`, `unsupported`, `validation`, with the field). A moved value or a missing record goes to the conflict path; `check` answers how many writes and associations the plan has, and the names of the fields that moved, never their values.
5. **`write <n>`**, one step per planned write: the plan again, then `reconcile` unless the write upserts by its marker (a create in `client_id` or `readback` mode), then `execute`. Each answers `{ index, op, ref }` and nothing else (decision 15). A demo write runs in the step's transaction, through the demo store.
6. **`record`**, under the session's lock: `proposal.synced` (each write that made, changed, or found a record, in plan order; an association write is counted in `associations`, which is every association the plan makes), its audit row and checkpoint, and the job `synced` with its records. Mirror rows of other CRMs that the writes touched go through a store WP7 fills; the demo store has already written the demo CRM's.

A job's steps are 4 plus its writes: 7 for a plan of 3 writes, under §4.5's 9. Every step is safe to run again: the steps that end a job re-read the log under the lock and append nothing when their own attempt already ended there.

#### Retries

- **By kind** (§4.2's table), inside one config per step that calls a CRM: up to 8 retries; a `rate_limited` answer retried while the step's attempt is at most 8, after its `Retry-After` (at least 1 s; HubSpot sends none: 10 s doubling); a `transient` one while the attempt is at most 5, 10 s doubling; any other kind fails at once as a non-retryable fault. An error that isn't a `CrmError` (a database that didn't answer, or a bug) is retried as transient, then fails as `unknown`. The attempt counts every failure of the step, so a step that met 429s first has fewer transient retries left.
- **Retries that ran out** end the job as the kind that was being retried; a timeout without a fault of its own is `transient` (code `timeout`); anything else unencoded is `unknown`.
- **Steps that only touch Postgres** retry 5 times from 10 s. The claim waits out a missing signing key: 10 retries, from 1 minute doubling to at most 8 hours (about 17 hours in all).

#### Approval identity, write intent, and lost acknowledgements

The job stores two private SHA-256 digests (migration 0021). At insertion, `approval_hash` binds the review's key, chosen mirror identities and external IDs, and the connection's ID, account, API base and mapping identity/content. Insertion happens with a sealed-session review, or at the seal or repair for earlier decisions. For an external CRM, the mirror row and connection configuration (account, base, schema and mapping) must have store timestamps at or before the decision. A changed row between a tray approval and its seal, or missing proof, leaves the job unable to write and the person can reopen it. Before the first valid claim the configuration timestamp still has to cover the decision. WP5 must supply that timestamp with its connection source and authorize the pinned account and API origin when the connection worker retrieves credentials. At the first valid claim, `plan_hash` binds that identity to the complete planned writes and live checks, including every marker and the adapter's idempotency modes. Each step rebuilds and compares that plan before a CRM call. Schema changes that leave the effective plan intact need no new approval. Neither digest exposes proposal text in a Workflow result.

Before sending a mutating HTTP request, the job reserves its write index under the session lock. `write_progress.next` is the number of completed writes. A non-null `sender` means that write might have been sent. The sender is unique to the invocation, so a late refusal from an earlier sender cannot clear a later one's intent. Every confirmed outcome, including a single or final write, advances the index and clears its sender. Record receipts stay in `records`. For the local demo, the intent, mutation and receipt share the store transaction.

A definite rejection of the original mutating HTTP request (including a 401 or 429) releases its reservation. A lost reply, ambiguous server response, or failure while parsing an accepted response preserves it. The sweep and failed attempts record outstanding delivery as `unknown / delivery_unknown`, with any earlier confirmed records. The review and correction writers refuse a fresh decision. A retry with provider-enforced identity can send the identical write again. For an unkeyed create, the existing job may reconcile a positive match. A negative lookup, even on a later manual Retry, leaves the outcome unknown and sends no create. A process that dies after reserving and before sending can therefore leave a genuinely absent record unresolved. Clearing that case needs authoritative provider evidence.

#### The failure and conflict paths

- **`fail`**, under the session's lock: `proposal.sync_failed` with the kind, the CRM's code, the field when the kind names one, the records that landed first, and whether Retry is offered; its audit row and a checkpoint; the job `failed` with its kind and code.
- Before the next write, the outbox saves each acknowledged record's index, operation, and external reference in `sync_jobs.records`. Retry keeps these receipts under the same review and job, uses the saved reference for the remaining writes, and includes it in any further failure. A 404 or duplicate on a later association ends in `proposal.sync_failed` with the corresponding kind and landed records. The approval stays closed to reopen, reapproval, and correction, including when an older writer reopened a known partial failure. Retrying the original job can finish the association without a second create.
- **`conflict`**, before any record landed: it reads the moved fields again through the connection (a record gone by then makes the conflict `gone`), then appends `proposal.sync_conflicted` and the system reopen (`proposal.reviewed` v3, `mode: "system"`, `reason: "conflict"`, undoing the job's review, with no sign-in, input, or time, on the `session` surface, and as `seen` each field's proposed value with the CRM's value now beside the one the reviewer saw), checked with `checkReview(..., { from: "sync" })` against the state after the conflict event, in one transaction, with their audit rows and one checkpoint. For a CRM other than the demo CRM it writes the live values into the mirror with history (`source: "sync"`), so the inbox's 3-way card shows them; the demo CRM's rows are the mirror. The job is `conflicted`, with the cause as its code. A write that meets a 404 is `gone`; one that meets a taken unique value is `duplicate`, naming the record that holds it.

#### The log writer

`appendSyncEvents(tx, sessionId, events, connectionId, options)` (`@earshot/db`) does the log part of claim, record, fail, and conflict: the session's advisory lock; the log, folded, and each event checked against it as it stands with the events before it (`checkSyncAppend`, shared with the memory world); the append after the last seq; `rebuildProjections`; then one audit row an event and one checkpoint (`request: "sync"`), last, keeping ADR-0032's lock order. Each sync event's audit row is ids and codes only: the session, the event (id, seq, and SHA-256 as `recordReviewAudit` computes it), the job, the review, the attempt, the CRM, the connection, and a success's records as `{ object, id }`, a failure's kind, code, and Retry, a conflict's cause. The reopen's row is a review's, as the flush records a reopen. Without a signer it refuses before writing anything (`AuditUnavailableError`).

#### Failing closed

Outside development, without a usable `EARSHOT_AUDIT_SIGNING_KEY`, nothing is written to a CRM without its trail: `dispatchSync`, the flush, and the sweep start no instance (the jobs stay `pending`, and each minute's sweep tries again), and a claim that finds no key retries with its job still `pending`. Development signs with the committed development key.

#### `ConnectionDO` (§4.6)

One per connection (`idFromName(connectionId)`), with an RPC `fetchCrm(request, call)`: the spec's `fetch(request, cost)`, renamed, since a stub's `fetch` is the object's HTTP handler and takes no second argument. It refuses at once while the connection needs reauthorizing (a 401 it answers itself); waits for a token from the provider's buckets (`Limiter` in `@earshot/crm`: HubSpot 90 calls per 10 s and 4 searches a second; Twenty 80 a minute, which `configure({ perMinute })` changes for a self-host; Attio 80 reads and 20 writes a second); adds the credential from a `CredentialSource` (WP5 unseals static keys, WP6 refreshes HubSpot's token; until then there's none, and a call is refused); pauses every call after a 429 until its `Retry-After` (10 s for HubSpot); marks the connection `needs_reauth` on a 401 or a missing credential; and keeps its health in its storage (the last success, the last error's kind, `needs_reauth`, any pause), which `health()` answers and `reauthorized()` clears. It returns the CRM's answer, so the adapter maps its status as it always does; a network error is rethrown in fixed words. It logs kinds and providers only. The demo CRM and the tests' direct contexts bypass it. The token never reaches a Workflow's params, a step's result, an event, a Queue message, a log, or an answer: a canary built at runtime, quoted back by a careless CRM, is checked against all of them.

#### The sweep's function: migration 0021

`sync_sweep_candidates(p_now timestamptz, p_limit integer)` is `SECURITY DEFINER`, owned by the tables' owner, with `search_path` pinned to `pg_catalog, pg_temp` and every name qualified, as migration 0013's trigger function is. It answers only `(workspace_id, user_id, job_id, state)`, at most `p_limit` rows (capped at 500), in due-time order from a cursor held in the owner-only `app_meta` table: `pending` jobs more than 2 minutes past `not_before`; `syncing` jobs claimed more than 2 minutes ago; and one `missing` row (with no job) for each user with an approval missing its job: in a sealed session, still its proposal's latest review, eligible more than 2 minutes ago but within a day, with no job for its review, not before an import's seal, whose record is a demo row or a row of an active connection, or, for a new record, in a workspace that has the demo CRM or an active connection and had loaded or connected it (`demo_crm.loaded`, `crm.connected` in its audit log) before the approval, so connecting a CRM later syncs nothing from before. Each pass fixes the eligibility cutoff when it starts. Each call advances the cursor under a row lock, commits, and releases the lock before the sweep calls Workflows. At the end of a pass the cursor resets. Live instances and new arrivals can therefore delay a check by a bounded page count without keeping the sweep on the same jobs. `PUBLIC` cannot call it. `earshot_app` can call it through `syncSweepCandidates`, with no direct access to the cursor. The workspace's own query of missed approvals (`missedApprovals`) keeps the same rule under row-level security, and a test holds the two together. pgTAP covers what it answers and who may call it. The spec's later migrations move up one again: WP5 0022, WP7 0023, WP11 0024.

#### Wrangler and CI

- `apps/edge/wrangler.jsonc` gains the `SYNC` Workflow (`SyncWorkflow`), the `CONNECTION` binding with `ConnectionDO` under migration tag `v2` (`new_sqlite_classes`), and a cron trigger, `* * * * *`. `scripts/render-wrangler.ts` names the Workflow per target (`earshot-sync`, `earshot-sync-pr-N`): Workflows are named per account, so a PR's instances never run in production's.
- `preview-cleanup.yml` deletes a closed PR's Workflow, with its instances, by `wrangler workflows delete earshot-sync-pr-N`, after deleting the edge Worker. Unverified until a preview deploy closes.
- The edge Worker's Vitest config gains a `sync` project whose entry swaps in the world in memory and MemoryCrm; the Workflow's binding is wrangler.jsonc's, so the plugin's introspection reaches it without a test-only binding. The bundle check also refuses `@earshot/crm/testing` and `/conformance` in the Worker's bundle.

#### Tests

- **workerd, with the plugin's introspection:** the real `SyncWorkflow` and `ConnectionDO`: the happy path through `ConnectionDO` to MemoryCrm; the window, skipped by `disableSleeps`; an undo before the claim cancels the job; a reopen after the claim is refused; a conflict reopens the card; a 429 is retried; `auth` fails the job retryably and marks the connection; `mockStepError` and `forceStepTimeout` on a write step leave one record; `ConnectionDO`'s credential, pause, `needs_reauth`, buckets, and health; the RPCs' refusals; and the canary.
- **Node, on PGlite:** jobs made once per approval, at the seal (and by the flush, with their starts on a redelivery), through the review route's writer and the route itself, and at the repair path's seal, and none without a CRM; the log writer's audit rows and checkpoint verify; a job end to end with the demo adapter; every session replaying after a sync, a cancel, a conflict, and a failure; the sweep starting a lost job, making a missed one, and failing a vanished one; its function agreeing with the workspace's own query; and the development runner syncing a demo approval end to end, once.
- **The chaos test (G2a; `packages/db/test/sync-chaos.test.ts`):** on the engine simulator, 1,000 jobs on MemoryCrm in each idempotency mode, and about 100 through PGlite and the demo adapter, with faults by seed at every point: a request failing before it reaches the CRM, after the CRM committed and before it answered, and after its answer's status; restarts at step boundaries and mid-step; timeouts after a step's work; every job started twice and some starts lost; two sweeps at once every minute; a 429 storm; undos racing the claim; values moved before the check; unmapped stages. It asserts zero duplicate records, zero jobs lost (each `synced`, `conflicted`, `canceled`, or `failed` with a reason), every session replaying and agreeing with its jobs, every audit export verifying, and no proposal text in any step's result; a failure names its seed (`CHAOS_SEED` replays it). HubSpot's and Attio's fakes join it when WP6 and WP8 add them.

#### What only a deploy can show

- Workflows on Cloudflare as miniflare's engine behaves in the tests: delay functions in a step's retries, `ctx.attempt`, `NonRetryableError` known by its name, a finished sleep found on replay, `createBatch`'s 10405, the error a missing instance's `get` throws, and Request and Response over a Durable Object's RPC.
- The function on Neon, and the Workers' database role being the tables' owner (so `set local role earshot_app` works, and the function sees every workspace).
- `wrangler workflows delete` in `preview-cleanup.yml` (and whether it asks to confirm), and a cron trigger on every preview (Workers Free allows 5 an account).
- §4.10's latency and cost targets, measured on the first deploy.
- The deploy steps still don't pass `EARSHOT_AUDIT_SIGNING_KEY` (ADR-0033), so outside development nothing syncs until it's set.
- The review route's `after()` on OpenNext (the Worker kept alive with `waitUntil`) starting jobs after the answer.

## Consequences

**Good**

- Every stored session still loads, through two more upcasters, and the demo's log is byte for byte the same.
- The log stays the record: replay, export, and the audit chain will see every sync, and the inbox reads one fold.
- The point of no return is a rule every writer shares, so a second tab, the socket, or a stale page can't reopen a proposal once the outbox has claimed it.
- A conflict reopens through a review, so status still means the latest decision.
- The sync rules are pure and tested at $0, and the fold refuses the worst violations again.
- The key and markers are pure, deterministic, and WebCrypto only, with committed vectors, so a retry anywhere finds its first try.
- A record's link can't carry a script, in TypeScript or in the lab.
- An approval that committed has a job that committed with it, and every way a job can stall ends: the sweep starts what wasn't started, makes what wasn't made, and fails what died, retryably.
- One orchestration runs in the edge Worker, on a seeded engine, and in `next dev`, so the chaos test and the development runner test what deploys.
- Writes land once under every fault the chaos test injects, in each idempotency mode and on Postgres.
- The token stays in `ConnectionDO`; Workflow state holds ids, codes, and field names, never proposal text or CRM values.
- Only one function crosses workspaces, and it answers ids and states.

**Bad**

- The fold fails on more writer bugs: a start for the wrong review, a result without a start or doubled, a result that names another review or CRM. Each stops that session's replay until it's fixed with a new event or an upcaster.
- Some rules live in code, not the schema (`checkSyncEvent`, the conflict reopen), so the lab's models accept events the writers would refuse; and the event contract checks a time zone's shape, so a stored zone `Intl` doesn't know still loads (readers fall back to UTC).
- Each proposal row repeats its latest attempt whole (`sync`, jsonb) beside `sync_state`.
- `sync_jobs` lost `external_id` and renamed two columns. Nothing had written them, but any outside query of the old names breaks.
- Once a proposal syncs, Earshot can't take it back: the rep fixes it in the CRM.
- A sync takes at least the window plus a few seconds; a lost start waits for the sweep, 2 minutes past the window or more.
- The sweep reports the receipts saved before an instance died. A CRM acknowledgement lost before its receipt is stored can still leave a record whose outcome the card cannot confirm.
- A step's retries count every failure, so a step that met 429s has fewer transient retries left; the limits per kind are approximate.
- `dispatchSync` takes each job's params, not bare ids as the spec wrote it; WP9's route passes what the review route's outcome answers.
- The development runner has no sweep: a job whose run threw in `next dev` stays where it stopped until the process restarts and the rep approves again.
- The memory world restates Postgres's store over maps; the shared rules (`checkSyncAppend`, `syncJobItems`) keep them together, and the PGlite runs and tests cover the SQL paths.
- Every preview runs a cron trigger.

## More information

- Spec: `reports/Earshot Phase 6 build spec.md`, decisions 2 to 7 and 15, §4.1, §4.2, §4.4, §4.9, and WP1.
- Contracts: `packages/core/src/contracts/events/{proposal-sync,proposal-reviewed,session-started,shared}.ts`, `packages/core/src/contracts/{crm-mapping,sync-route}.ts`.
- Upcasters, projections, and rules: `packages/events/src/{upcasters,review-rules,corrections,sync-rules}.ts` and `packages/events/src/projections/{proposals,session}.ts`.
- The SDK: `packages/crm/src/{adapter,errors,markers}.ts`.
- Storage: `packages/db/migrations/0019_sync_columns.sql`, `packages/db/src/projections.ts`, and `packages/db/test/pgtap/98_sync.sql`.
- Tests: `packages/core/test/{contracts,events}.test.ts`, `packages/events/test/{registry,projections,review-rules,corrections,sync-rules}.test.ts`, `packages/crm/test/{markers,errors}.test.ts`, `packages/db/test/projections.test.ts`, `apps/edge/test/sessions/{flow,reviews}.test.ts`, and `lab/tests/test_contracts.py`.
- Regenerate the demo snapshot on purpose with `pnpm --filter @earshot/events test -u`, and review the diff.
- The outbox (WP3): `packages/crm/src/outbox/` (the orchestration, the steps, the shared rules, the sweep, dispatch, the runner in process), `packages/crm/src/limits.ts`, and `packages/crm/src/testing/{engine,memory-sync,outbox-fixtures}.ts`; `packages/db/src/{sync-jobs,sync-log,sync-store,sync-sweep}.ts`, `packages/db/migrations/0021_sync_sweep.sql`, and `packages/db/test/pgtap/99_sync_sweep.sql`; `apps/edge/src/sync/{workflow,connection-do,cron,dispatch,io}.ts`, `apps/edge/src/{flush,queue,index}.ts`, and `apps/edge/wrangler.jsonc`; `apps/web/lib/sync/` and `apps/web/lib/reviews/routes.ts`.
- Tests (WP3): `packages/crm/test/outbox.test.ts`, `packages/db/test/{sync,sync-chaos}.test.ts`, `apps/edge/test/sync/{workflow,connection}.test.ts`, `apps/edge/test/node/flush.test.ts`, `apps/web/test/{review-routes,sync-dev-runner}.test.ts`, and `scripts/render-wrangler.test.ts`.

## For ADR-0024's amendment (WP15)

Draft text for ADR-0024's "Phase 6: the sync outbox" section, for WP15 to place:

- **The edge Worker** also runs the sync outbox (docs/adr/0040): `SyncWorkflow`, one instance per job attempt; `ConnectionDO`, one per CRM connection (migration tag `v2`); a cron trigger, every minute, whose `scheduled()` runs the sweep; and two more RPCs on the default entrypoint for the web app's `EDGE` binding, `dispatchSync(jobs)` (at most 100 jobs' params a call) and `retrySync(job)`, answered rather than thrown on a bad argument, like `purgeSessions` and `sealSessions`.
- **The flush**: an append that writes `session.sealed` also makes the sync jobs its approvals owe, in its transaction, after the rebuild and before the audit rows. Once the message is confirmed, the consumer starts every job the session still has `pending`, also on a redelivery; a start that fails retries the message, as the consumer's other failures do. Without a usable audit signing key nothing starts, and the sweep starts the jobs once a key works.
- **`SessionDO` doesn't change**: the seal is still its last event, and every write after it, the sync's included, is Postgres's, under the session's lock.

