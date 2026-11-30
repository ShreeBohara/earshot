# Status and plan

This file says where Earshot stands and what comes next. Any agent or person picking up the work starts here.

**Handoff verified November 29, 2026 (Pacific). Last inspected main commit: `ea0bbb3` (#76).** This file can lag behind the repo, and when they disagree, the repo wins. Check `git log origin/main`, `gh pr list`, and the branches before you rely on it.

## What Earshot is

Earshot is an open-source, bring-your-own-key sales-debrief app.
- A rep talks for a minute after a call, and Earshot turns that into proposed CRM changes, each quoting the rep's words as evidence.
- The rep reviews every change before anything reaches the CRM. Verified CRM write-back is the product.

The core loop is capture, understand, verify, sync, remember. [AGENTS.md](AGENTS.md) maps the code, and [ROADMAP.md](ROADMAP.md) has the ten phases.

The stack:
- pnpm and Turborepo;
- Next.js 16 on Cloudflare Workers through OpenNext;
- a Hono edge Worker with one Durable Object per session;
- Postgres with row-level security (Neon in production, PGlite in development);
- Better Auth;
- a Python lab for evals and research.

## How to pick this up

1. **Read** this file, then [AGENTS.md](AGENTS.md) (the map, commands, gates, and conventions), then your phase in [ROADMAP.md](ROADMAP.md) and the ADRs it names in [docs/adr](docs/adr/README.md).
2. **Check the live state:** what's merged, which PRs are open, and which branches hold work in progress (below).
3. **Think before you build.** This file says what the project intends, not how to do it.
   - Before a phase or a sizeable piece of work, check the day's tools, versions, prices, and limits.
   - Look for a better way: a newer library, a service, an open-source repo, or a simpler design.
   - Then decide what's best for the project, and record the decision and its reasons in an ADR.
   - When the code, a measurement, or better information disagrees with a plan, change the plan.
4. **Keep the rules that don't change:**
   - Users' AI keys stay on their device. The browser calls the selected provider directly. [ADR-0048](docs/adr/0048-device-provider-calls.md) CRM credentials have a separate lifecycle.
   - Development costs $0: mocks, recorded cassettes, PGlite, and the demo CRM.
   - Anything that calls a paid provider or costs money needs the owner's approval first.
   - Hosting stays at about $20 a month at most.
   - No personal data goes into commits, fixtures, or docs. The repo is public.
5. **Ship small:**
   - one work package per PR, with its tests;
   - Conventional Commit titles, squash-merged.
   - `main` needs the `checks`, `ui`, and `semantic-pr` jobs green and every review thread resolved.
   - Codex reviews each PR, and CodeQL's alerts also block merging.
6. **Keep this file current:** update it in the same PR as the change it reports. Keep it short, and link to PRs, ADRs, and the roadmap rather than copying them.

## Where it stands

| Phase | State |
|---|---|
| 1. Reset and foundations | Built |
| 2. Event-sourced core, auth, and data | Built |
| 3. Voice engine v2 and the capture experience | Built; the speech-to-speech engine was cut |
| 4. Understanding: proposals, entity linking, two witnesses | Built |
| 5. The trust layer: review inbox and approval policies | Built (#52 to #70); some checks wait on the owner (below) |
| 6. Real CRM sync | Contracts, SDK, outbox and Twenty on main. Connection management in this change. |
| 7 to 10 | Not started |

Nothing is deployed yet. Each phase's status note in [ROADMAP.md](ROADMAP.md) says what shipped, what was cut or moved, and what's still to run.

### Phase 6, in progress

Phase 6 makes approved changes land in real CRMs exactly once. It adds:
- an adapter SDK with a conformance suite;
- an idempotent outbox on Cloudflare Workflows;
- Twenty, HubSpot, and Attio adapters;
- a CRM mirror for entity linking.

[ROADMAP.md](ROADMAP.md) has its gate.

| WP | What | State | Branch / PR |
|---|---|---|---|
| 1 | Sync contracts: the four sync events, `proposal.reviewed` v3, `session.started` v2, `@earshot/crm`'s types, migration 0019 | Merged | #71 |
| 2 | Adapter SDK: plans and their dry run, the error taxonomy, a reference CRM, the conformance suite, the demo CRM as an adapter, migration 0020 | Merged in #72. An explicit non-USD amount stops before planning a write. The original USD and historical amount paths pass. | `feat/p6-sdk`, #72 |
| 3 | The outbox: sync jobs, `SyncWorkflow`, `ConnectionDO`, the sweep (migration 0021), a development runner, the chaos test | Jobs bind approval to destination and plan, preserve receipts across retries, and keep sample writes in the demo. PostgreSQL enforces read-only loading. | [#75](https://github.com/ShreeBohara/earshot/pull/75) |
| 4 | Twenty adapter, a Twenty fake, and a `crm` CI job with Twenty in Docker | Disposable Docker suite, real review-to-write and 200-job chaos checks. The `crm` CI job publishes the observed counts. | [#76](https://github.com/ShreeBohara/earshot/pull/76) |
| 5 | Settings → CRM, credential storage and verified mapping | Owners can verify, replace and remove workspace credentials for Twenty, HubSpot and Attio. HubSpot personal access uses the same verified portal. | [Connection modes](docs/adr/0051-provider-connections.md) |
| 6 | HubSpot adapter and authorization on the `2026-09` API | Service Key and owner-bound OAuth delivery are verified against synthetic HTTP. The owner-run HubSpot G1 remains open. | [Adapter](docs/adr/0044-hubspot-adapter.md) |
| 7 | The mirror: backfill, polling, history, migration 0023 | Verified connections backfill immediately and poll every five minutes. The inbox reads changes against the value when the rep spoke. | `codex/p6-mirror-polling` |
| 8 | Attio adapter | Workspace tokens, record upserts and native notes/tasks are verified on synthetic HTTP. Creating records requires a writable unique marker. Live account verification remains open. | [Adapter](docs/adr/0049-attio-adapter.md) |
| 9 | Inbox and capture tray | Sync status, safe retry and reopen, three-way conflicts and an exact write preview. Previewed approval checks its receipt in the review transaction. | `codex/p6-inbox-sync` |
| 10 | CRM owner verification kit | Synthetic HTTP cases prove the $0 dry gate for all three adapters, including recovery after delayed readback. The owner-run sandbox smoke verifies an adapter note and its target. Full HubSpot product G1 remains pending. | [Dry command and owner instructions](docs/crm-live.md) |
| 11–14 | Cuttable: search past 250 records, webhooks, a mapping page with "Sync now", embeddings (cut first) | Not started | |
| 15 | Docs: ADRs 0040–0046, threat model v1.4, and the gate | Not started | |
| 16 | Live runs in a HubSpot test account and an Attio workspace | The owner's | |

**Done when, for each remaining package:**
- **WP4:** the conformance suite passes against a real Twenty, and so do G1 (debrief, review, approve lands in Twenty) and G2 (200 jobs through a fault proxy, zero duplicates), in the `crm` job.
- **WP5 and provider connections.** Owners verify, rotate or remove a credential through Settings after a sign-in within five minutes. Workspace credentials support shared delivery and polling. Switching a verified HubSpot portal to personal OAuth pauses shared polling and limits delivery to that owner’s approved creates and activities. A verified Service Key for the same portal restores shared delivery. Both providers have offline tests from credential verification through preview, approval and delivery to the selected record. [Provider connection decisions and Worker configuration](docs/adr/0051-provider-connections.md)
- **WP6 and WP8:** each adapter passes the suite on its fake. Verify the provider enforces unique creates or upserts. After an ambiguous activity write, reconcile by marker and association. A search miss leaves the outcome unknown.
- **WP7:** a change made in the CRM reaches a 3-way card in the inbox, by polling every 5 minutes after a backfill.
- **WP9:** waiting, syncing, synced (with a link), and "didn't sync" (with Retry and Reopen) show on cards. A conflict shows the 3-way card again. The end-to-end test passes, with axe in light and dark.
- **WP10:** its dry mode runs against the fakes.
- **WP15:** the ADRs are accepted, and the gate runs:
  - G1: the full path lands in Twenty in CI, and in a HubSpot test account by the owner;
  - G2: zero duplicates under injected failures;
  - G3: all three adapters pass the conformance suite.

The pinned Twenty v2.63.0 Docker run passes 48 applicable conformance cases. Fourteen cases use the fake or cover capabilities the server does not expose. A cassette debrief produces four proposals, and only its eligible approved note reaches the correct company. The fault test inspects the 100 notes, 100 tasks and 200 target rows the server actually stores. Chromium also connects Settings to disposable Twenty, captures a turn, previews and approves it. The two previewed mutations match the observed HTTP requests. The server stores exactly one note and one matching company association through repeat approval and reload. Hosted CRM accounts and the release review still need their own evidence. [Browser acceptance and local flush](docs/adr/0050-local-session-flush-and-twenty-browser.md) [Twenty decision and limitations](docs/adr/0042-twenty-adapter.md)

Settings → CRM supports multiple Twenty destinations. Owners confirm recent sign-in before connecting or disconnecting. Tests cover a fresh login returning to CRM, five-minute expiry, credential removal, a real review through the local runner, and signed audit checkpoints. Chromium exercised the settings interaction in two themes and at a narrow width. Hosted use requires `EARSHOT_CRM_MASTER_KEY` and the exact `EARSHOT_TWENTY_ORIGINS` on both Workers. [CRM connection configuration](docs/adr/0043-crm-connections.md)

The HubSpot adapter requires a writable unique `earshot_write_id` property for a record type it will create. An activity carries an exact marker and its parent association. A missed lookup following a lost acknowledgement leaves that job unresolved until a positive read. Live API behavior and permissions still need a test account. [HubSpot API decisions](docs/adr/0044-hubspot-adapter.md)

The mirror commits each bounded page and cursor together. The local inbox regression shows Manager at speech time and Director after a provider edit. A resumed poll reads the next change without losing the original comparison. [Mirror decisions and supported changes](docs/adr/0045-crm-mirror.md)

### Inherited branches

At handoff, #72 was the only open PR. Its original head passed CI. The currency regression was found during independent integration review and fixed in `cc1e86c`; lint, typecheck and tests passed locally. [#74](https://github.com/ShreeBohara/earshot/pull/74) shipped the release plan. WP3 and WP4 still need integration PRs.

- **The stack:** WP1 (`3740b55`, followed on main by the status-only #73) ← `feat/p6-sdk` (7c29ee6, #72, WP2) ← `feat/p6-outbox` (20f63c8, WP3) ← `feat/p6-twenty` (c642808, WP4, work in progress). Each branch is cut from the one before, and all three are pushed.
- **Restacking:** record each child's actual fork point before its parent merges. Replay only the child's commits onto the verified squash on a fresh integration branch and compare the ranges. Keep the inherited branches as recovery points. For an already-reviewed dependent PR, an ancestry-only merge is safe once the previous parent and its main squash have the identical Git tree. The #75 parent and squash both had tree `1f9c941`.
- **Migrations taken:** 0019 (WP1), 0020 (WP2), 0021 (WP3), 0022 (WP5), 0023 (WP7) and 0024 (provider connections). Deferred WP11 takes the next free migration number if it ships. CI enforces immutability of merged migration SQL.
- **The Twenty images** (`twentycrm/twenty:v2.63.0`, `postgres:16`, `redis:7.4`) are pulled on the owner's machine. WP4's compose file is `packages/crm/docker/twenty/compose.yml`.
- **Hosted readiness:** production and preview have separate owner opt-ins. Offline preflight prepares and validates both Workers' audit signer, CRM master key and allowed Twenty origins before hosted infrastructure changes. Hosted web and edge checkpoints, a verified CRM connection and an approved external write still require an owner-authorized deploy. [Hosting and rotation](docs/beta-hosting.md) · [Deployment decision](docs/adr/0052-beta-deployment-readiness.md)

**Inherited implementation notes.** ADR-0040 records the outbox and ADR-0041 records the merged SDK. WP15 reconciles the shipped decisions and their gate evidence.
- **Sync events and jobs:**
  - Every sync event names its proposal (`proposalId`).
  - A record link (`ExternalRef.url`) must be http or https.
  - A job's `last_error` holds a code, never a CRM's message.
- **The demo adapter** talks to a small `demo:` API served from a `DemoStore`, whose `withEmail` serializes a contact email's check and write.
- **Errors and stages:**
  - 408 maps to `transient`, 410 to `not_found`, and `invalid_grant` to `auth` at any status.
  - A stage's "clear winner" means no other stage within 0.1 similarity.
- **Redaction:** `redact` masks Authorization values with a scan, not a regex.
- **The orchestration:** one orchestration runs over a `StepRunner` and a `SyncIO`, with three runners:
  - `SyncWorkflow`, on the edge Worker;
  - `WorkflowEngine`, a deterministic simulator for the tests and the chaos test;
  - an in-process runner for zero-setup `next dev`, where PGlite lives inside the web process.
- **Dispatch:** `dispatchSync` takes `{ jobId, workspaceId, attempt }`, since the edge Worker can't read jobs across workspaces.
- **Reading jobs:** `SYNC_READER` is a synthetic user id. The callback receives only job and session lookup methods. PostgreSQL enforces `READ ONLY` inside tenant isolation. The PGlite regression expects SQLSTATE `25006` for a write.
- **The sweep:** its `SECURITY DEFINER` function, `sync_sweep_candidates`, returns only ids and states across workspaces, never values. A durable cursor advances across bounded batches, including when older Workflow instances are still live. Queued CRM requests recheck provider backoff before sending.
- **The window** is decided at `load`, because Workflows' `sleepUntil` throws for a time already past.
- **No signing key:** a claim without an audit signing key retries for about 17 hours, then fails retryably.
- **Twenty v2.63.0, run locally** (worked out for WP4):
  - Its bootstrap works headless through `/metadata`, as six calls in order: `signUp`, `signUpInNewWorkspace`, `getAuthTokensFromLoginToken`, `activateWorkspace`, `getRoles` (for the Admin role), then `createApiKey` and `generateApiKeyToken` together.
  - A create takes a client-chosen `id`, but only UUID versions 1 to 5. The adapter therefore puts the marker's bits in a version-4 layout (`twentyRecordId`), and `client_id` is the default idempotency mode.
  - A duplicate is a 400, not a 409. That covers the same id again, a taken email (case-insensitive), and a repeated note-target pair.
  - A bad key gets a 401 and a missing one a 403. A 429 carries `Retry-After: 1`.

## Beta execution plan

[ADR-0047](docs/adr/0047-beta-sync-release-gates.md) records the sequencing and acceptance criteria. Each row ends in a reviewed PR and evidence on its head. Independent work uses separate worktrees. Required checks are `checks`, `ui`, and `semantic-pr`; also inspect CodeQL and resolve review findings before squash merge.

| Order | Work package | Evidence required to advance |
|---|---|---|
| 1 | Finish SDK review (#72). Preserve deal currency through planning, or refuse an unsupported amount before any write. | Golden preview and execution match. Explicit non-USD amounts cannot become USD. Legacy amounts retain their documented semantics. |
| 2 | Restack WP3. Bind retries to the approved target, connection and plan. Preserve partial writes. Isolate sample sessions and enforce read-only job loading. | Induce a lost acknowledgement, changed mapping, disconnect, and deleted association target. Count CRM objects after retry/reapproval. A sample approval with a real connection configured produces no external request. PGlite proves tenant and read-only restrictions. |
| 3 | Complete the Twenty vertical slice (WP4) on the pinned Docker image. Use deterministic client IDs for creates. | Conformance, a debrief through review and approval to the correct record and association (G1), and 200 fault-injected jobs (G2). Inspect external records for duplicates, including overlapping requests. CI publishes counts and terminal outcomes. |
| 4 | Wire WP5 connections, the mirror backfill and polling (WP7), then the review surfaces (WP9). Exercise them together on Twenty and the demo. | Step-up on connect/disconnect, credential isolation, cross-workspace refusal, visible external change, exact write preview, honest status after partial or uncertain delivery, working retry and three-way conflict resolution. Check keyboard, narrow and wide screens, light/dark, reduced motion and axe. Record an agreed test fixture and timings on these screens. |
| 5 | Implement HubSpot (WP6) and Attio (WP8) against fakes in separate PRs. Finish WP10's dry runner. | All three adapters pass the same suite (G3). Test stale reads, required fields, associations and ambiguous POST responses. Capabilities must work on the promised plan. Require provider-enforced identity for unattended replay. |
| 6 | Close the AI key boundary before enabling hosted capture. Audit Settings, speech-token minting, extraction, recap and the optional vault. | With synthetic canaries, browser requests to Earshot, session frames, Workers, server storage and logs contain no user AI key. Preserve server-side approval, evidence and policy checks. Verify capture end to end. |
| 7 | WP15 release review. Reconcile ADRs and the threat model. Collect the CI run and exact revision for each gate. | Report the offline/Docker gates separately from owner runs. The HubSpot test-account G1, Attio live check and deployment require the owner. Mark beta only when its release gates have evidence. Then take up Phase 7. |

WP11–14 stay outside the release path unless a required gate demonstrates a need. The Phase 5 pilot, screen-reader passes and threshold decisions remain with the owner.

**Device credentials.** At handoff the web Worker validated, minted speech tokens and could store a user's key. SessionDO received the key for extraction and recap. The browser now performs those calls directly and sends bounded results. SessionDO validates the model, stored transcript, evidence and policy before recording proposals. An offline Chromium canary exercises Earshot HTTP and WebSocket traffic. Provider reachability on real keys and devices remains an owner check. Hosted review also needs the audit signing key on both Workers. [Device provider calls](docs/adr/0048-device-provider-calls.md)

**What the earlier gates establish.** Phase 4's committed linking baseline has 313 decisions in 360 mentions and two wrong accounts among the decisions. The Phase 5 time is a scripted estimate (6.485 s). The human pilot is pending. The desktop browser checks cover keyboard, focus, and serious/critical axe findings on exercised states. The linking, understanding and recap commands passed again on this checkout using the offline fixtures. The live speech latency target and manual assistive-technology checks still need evidence. [Baselines](packages/evals/baselines/) · [UI test helper](apps/web/e2e/support/axe.ts) · [Pilot protocol](docs/pilot/pre-registration.md)

## Later

The phases after 6, in short. [ROADMAP.md](ROADMAP.md) has each one's scope and gate.

| Phase | Goal | Done when |
|---|---|---|
| 7. Memory, commitments, and briefs | Past calls make the next one better | Cited answers are at least 95% faithful on a question set; briefs render in under 3 s; nudges fire on a fake clock |
| 8. Research: the benchmark and the two-witnesses study | Turn Earshot's claims into published, reproducible results | The benchmark is public; at least four experiments are reported with intervals; spend is at most $30 |
| 9. Everywhere: MCP, mobile, local mode, imports | Earshot works from a phone, from an AI assistant, and offline | The MCP server works in Claude and ChatGPT; the mobile app records 5 minutes with the screen locked; local mode has published accuracy |
| 10. Production hardening and launch | It runs like a product, and a stranger can self-host it in 15 minutes | Self-hosting from the README takes under 15 minutes; two weeks of daily use keep the targets green |

**Releases:**
- v2.0-beta comes after Phase 6: real CRM sync with review, invite-only.
- v2.0 comes after Phase 10.

**If time runs short:** the core is Phases 1 to 6 plus the benchmark half of Phase 8. Then add Phase 7, then 10, then 9.

## Waiting on the owner

These need the owner's people, devices, accounts, money, or judgment. Agents report them and don't decide them.

- **Phase 5's pilot** (gates G1b and G2b): five people, about five hours. First, fill the pre-registration's three blanks: the commit SHA, the set's SHA-256, and the Phase 8 reporting and ethics decision.
- **Screen-reader passes** (gate G3b): VoiceOver on a Mac and an iPhone, and NVDA on Windows.
- **The review-time target:** the scripted reviewer's estimated median is 6.49 s per card against a 4.0 s target. CI holds it at its own baseline for now. The options are shorter cards, a different target, or a hard 4.0 s.
- **The loud-card ceiling:** loud cards are 15.8% (119 of 751) against a 15% budget. CI gates them at an interim 18%.
- **Live checks, each needing approval:**
  - Phase 5's recap live check, under $0.01;
  - Phase 4's live smoke-eval baseline, about $0.09 with the prompt cache;
  - Phase 4's second-witness live check, under $0.01;
  - Phase 4's confusion mining on real speech-to-text, under $0.50;
  - Phase 3's provider spike and latency gate, about $1.
- **Deploys:** the Cloudflare, Neon, and Chromatic accounts and their secrets, plus an audit signing key on both Workers. Until then nothing is deployed, and a deployment would refuse reviews.
- **Phase 6's live checks:** a free HubSpot test account and a registered app, and a free Attio workspace. Twenty runs in Docker and needs no account.

## The UI bar

The UI matters as much as the backend. Earshot should feel clean, fast, and modern. UI quality is part of every work package's done-when, not a polish pass at the end.

**Principles:**
- The transcript is evidence, not decoration.
- Calm by default, and loud only for what needs a decision.
- Keyboard-first on desktop, thumb-first on mobile.
- Fast and accessible everywhere.

**A bar you can measure:**
- interactions under 200 ms at the 75th percentile (INP);
- the main screens' largest paint under 2.5 s on a mid-range phone, with no layout shift;
- WCAG 2.2 AA, with axe clean in light and dark, 24 px targets, and focus always visible;
- motion of 150 to 250 ms, with a reduced-motion version of everything;
- light and dark themes both first-class.

**Built so far:**
- OKLCH color tokens generated from three inputs, with contrast checks (`packages/tokens`);
- Base UI components with Storybook stories and axe tests (`packages/ui`);
- Geist, Geist Mono, and Instrument Serif;
- the WebGL orb, with a still version for reduced motion;
- review cards that take a record choice on 1 to 3;
- View Transitions in the capture tray;
- axe in every inbox state in CI.

**Not built yet:**
- performance budgets in CI (Lighthouse, INP, and bundle size), planned for Phase 10;
- visual regression tests (publishing Storybook waited on Chromatic);
- a ⌘K command palette;
- evidence threads (hover a field, and a line draws to the words it came from);
- the session scrubber;
- the Today screen and account pages, which belong to Phase 7.

**Worth weighing,** for the agent to decide:
- move the performance budgets forward to before v2.0-beta, and measure before polishing;
- give the screens Phase 6 adds (CRM connections, field mapping, the sync status on each card) the same care as the inbox;
- run a short audit against the principles above before each release.

## Where else to look

- [AGENTS.md](AGENTS.md): the code map, commands, gates, and conventions.
- [ROADMAP.md](ROADMAP.md): the ten phases, their gates, and each phase's status.
- [docs/adr](docs/adr/README.md): every architectural decision, and why.
- [docs/architecture.md](docs/architecture.md) and [docs/threat-model.md](docs/threat-model.md).
- The owner keeps the detailed phase specs, the original plan, and a fuller Phase 6 handoff (each build agent's brief, PR drafts, and Twenty's bootstrap scripts) outside the repo. ROADMAP.md and this file are their public summary.
