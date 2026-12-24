# Architecture

Earshot is an open-source, bring-your-own-key voice layer for CRMs. A rep talks through a debrief, Earshot turns it into typed, linked CRM proposals with the evidence behind each field, a human approves them, and approved changes sync to the CRM.

The core loop is **capture, understand, verify, sync, remember**.

This page shows the target system, what Phase 1 deploys, how Phase 4 turns a spoken turn into linked proposals, and how Phase 5's trust layer turns a proposal into a decision someone can check later. The reasons behind each choice are in the [decision records](adr/README.md). Some boxes in the system diagram arrive in later phases (see [ROADMAP.md](../ROADMAP.md)).

## System diagram (target)

```mermaid
flowchart TB
  subgraph Client["Browser, PWA, Expo app"]
    Mic["Mic, Silero VAD, speech-to-text stream"]
    UI["UI: Today, Capture, Inbox, Accounts, Cmd+K"]
    Device["On device: API keys, 24 h evidence audio,<br/>local mode (WebGPU)"]
  end

  subgraph CF["Cloudflare Workers"]
    Web["Next.js 16 app (OpenNext), Hono API,<br/>signed session tickets"]
    DO["SessionDO, one per session:<br/>agent loop, proposals, event log"]
    Jobs["Queues to Postgres projector<br/>Workflows to CRM sync outbox<br/>WatchDO and an hourly cron for lost jobs"]
  end

  PG[("Neon Postgres<br/>RLS, pgvector, pg_trgm<br/>events, proposals, memory")]
  CRM["HubSpot, Twenty, Attio, community adapters<br/>(read-only CRM MCP in voice, optional)"]
  MCP["MCP server"]
  Assistants["Claude, ChatGPT, Cursor<br/>(MCP Apps review cards)"]
  Lab["Python lab (uv): CRM-Capture-Bench,<br/>experiments, training to ONNX"]

  AI["Selected speech and language-model providers"]
  Device -->|"direct provider credentials"| AI
  Web -->|"session tickets"| Client
  Client <-->|"WebSocket: sequence-numbered events"| DO
  Web --- DO
  DO --> Jobs
  Jobs --> PG
  Jobs -->|"typed adapters, approved writes only"| CRM
  PG --- MCP
  MCP --- Assistants
  Lab -.->|"shared JSON Schema contracts"| Web
```

## How the pieces fit

- **Voice.** The browser streams audio to a speech-to-text provider with the user's CRM names as keyterms. The browser connects directly to the provider ([ADR-0001](adr/0001-two-voice-engines-cascaded-by-default.md), [ADR-0002](adr/0002-browser-connects-to-providers-directly.md)).
- **Session brain.** Each session has one Durable Object that runs the agent loop and writes every event to an append-only log ([ADR-0003](adr/0003-durable-object-per-session.md), [ADR-0004](adr/0004-event-sourcing-for-sessions.md)).
- **Understanding.** Utterances become proposals. The model quotes what it heard, a deterministic linker resolves names to records in two stages, dates and amounts are re-read from the words, a biased and an unbiased transcript are compared, and each field carries its evidence ([ADR-0027](adr/0027-contracts-and-the-understanding-pipeline.md) to [ADR-0030](adr/0030-normalizers-and-faithfulness.md); see "The understanding pipeline (Phase 4)" below).
- **Verification and sync.** The model can only create proposals. A human approves them in the review inbox, or a policy the rep chose approves unmarked ones, and each decision lands on a hash-chained, signed audit trail. The durable outbox delivers eligible approvals through the selected CRM adapter ([ADR-0007](adr/0007-crm-writes-only-through-approved-proposals.md); see "The trust layer (Phase 5)" below).
- **While nobody is there.** Lost deliveries and CRM changes are looked for every minute while somebody is using Earshot. Otherwise only an hourly sweep opens the database, so it can sleep ([ADR-0075](adr/0075-let-the-database-sleep.md)).
- **Keys.** The browser sends AI credentials directly to the selected provider. Session frames carry bounded model results. [Device provider calls](adr/0048-device-provider-calls.md)
- **Contracts.** Zod schemas in TypeScript export to JSON Schema, which generates the Pydantic models the Python lab uses ([ADR-0011](adr/0011-typescript-product-python-lab.md)).

## Phase 1 deployment

The hosted stack has two Workers and a Neon project. Production uses the protected production environment on main. The owner can enable previews for same-repository PRs. An authorized preview gets isolated Workers and a database branch from the seed-only development database. [Preview architecture](adr/0017-per-pr-environments.md) · [Current deployment controls](beta-hosting.md)

```mermaid
flowchart LR
  subgraph Prod["Production (deploys from main)"]
    WebP["Worker: earshot-web"]
    EdgeP["Worker: earshot-edge<br/>(SessionDO)"]
    NeonP[("Neon branch: production")]
    WebP -->|"service binding EDGE"| EdgeP
    WebP -->|"DATABASE_URL"| NeonP
  end

  subgraph PR["Per pull request N (branches in this repo only)"]
    WebN["Worker: earshot-web-pr-N"]
    EdgeN["Worker: earshot-edge-pr-N<br/>(SessionDO)"]
    NeonN[("Neon branch: preview/pr-N")]
    WebN -->|"service binding EDGE"| EdgeN
    WebN -->|"DATABASE_URL"| NeonN
  end

  Dev[("Neon branch: dev<br/>seed data only, no expiry")]
  Dev -->|"fork on an authorized preview"| NeonN
  NeonP -->|"parent of"| Dev
```

The `/api/health` route on each web Worker checks web to edge to Durable Object. Asked with `?db=1`, as a deploy's smoke test asks it, it checks web to Postgres too: it reads the branch name stored in the database, which shows the Worker is connected to the right branch. A plain visit leaves the database alone, because it would wake it.

When a PR closes, the web Worker, the edge Worker, and the Neon branch are deleted, in that order. A daily janitor removes anything left behind, and Neon branch expiry is the last backstop.

## The understanding pipeline (Phase 4)

One turn, from the rep's words to a `proposal.created` event. The browser calls its selected provider. SessionDO checks the returned draft against its own transcript. The understanding step is pure TypeScript, so a turn waits on nothing but the model's answer: no Postgres query, no second service.

```mermaid
flowchart LR
  subgraph Browser
    Mic["Microphone"]
    STT["Speech-to-text stream<br/>(Deepgram, rep's key,<br/>CRM names as keyterms)"]
    Buf["The turn's audio<br/>(press to release + 200 ms, up to 120 s)"]
    Groq["Groq Whisper, no keyterms<br/>(opt-in, rep's Groq key)"]
    Ext["Device calls Claude or Groq for a quoted draft"]
    Mic --> STT
    Mic --> Buf
    Buf --> Groq
  end

  subgraph DO["SessionDO, one per session"]
    Und["understand(): evidence by quotation,<br/>the entity linker, the normalizers,<br/>the faithfulness check"]
    Cmp["Witness comparison:<br/>conflict flags, links downgraded to asks"]
    Log[("Session event log")]
  end

  STT -->|"final transcript"| Ext
  Ext -->|"bounded draft and input fingerprint"| Und
  Und -->|"proposal.created v2"| Log
  Und -.->|"the turn's link context"| Cmp
  Groq -->|"witness: the unbiased transcript"| Cmp
  Cmp -->|"utterance.final, proposal.flagged, turn.witnessed"| Log
```

1. **The biased transcript.** The browser streams audio to the speech-to-text provider with the CRM's names, and the deal stages ([ADR-0060](adr/0060-names-stages-and-doubt.md)), as keyterms, so names come out spelled the CRM's way. That helps when they're right and hides it when a similar name was misheard.
2. **Extraction** ([ADR-0025](adr/0025-llm-adapters-on-ai-sdk-7.md), Phase 4 amendment). The prompt carries no CRM list. The model returns proposals whose fields quote the transcript, and whose target is the name as the rep said it, never a record id.
3. **Linking** ([ADR-0028](adr/0028-entity-linking.md)). Candidates come from sound (Double Metaphone and a homophone list), character trigrams, and context: the account open in Earshot, earlier links in the session, and the company said alongside. A logistic scorer, calibrated Platt-style on the confusable-name set, gives each candidate a probability. The linker links when the best candidate's probability is at least τ_link and leads the runner-up by δ, proposes a new record when all candidates together fall below τ_new, and otherwise asks the rep. A link below 0.97 carries `link_uncertain`. Words that aren't in the transcript are never linked.
4. **Values** ([ADR-0030](adr/0030-normalizers-and-faithfulness.md)). Dates (chrono, plus Earshot's weekday rules) and amounts are re-read from the quoted words. Where the reading is unique and differs from the model's value, it replaces it; the model's value is kept beside it and flagged `value_mismatch`. Negations and self-corrections are checked against the words.
5. **The second witness** ([ADR-0029](adr/0029-the-second-witness-in-the-browser.md)). If the rep turned it on, the browser posts the turn's audio to Groq's Whisper with no keyterms and sends the transcript to `SessionDO`. `SessionDO` re-runs the linker on the witness's words in the same context. Where the two readings disagree, it flags `witness_conflict`, and a decided target (a link, or a new record) becomes a question.
6. **The gates** ([ADR-0031](adr/0031-eval-harness-v1.md)). `eval:linking --check` (the confusable-name set) and `eval:understanding --check` (200 debriefs through offline cassettes) run in CI's required `checks` job at $0. An opt-in live smoke eval runs a real model on 30 of the debriefs.

## The trust layer (Phase 5)

From a proposal to a decision someone can check later. A session's log has two writers that never write at once: `SessionDO` while the session is live and for a short grace after it ends, then the web Worker, once Postgres holds the session's seal. Every decision is a review event and a row on the workspace's audit chain.

```mermaid
flowchart LR
  subgraph Browser
    Tray["Capture tray<br/>(the inbox's card)"]
    Inbox["Inbox at /inbox<br/>(the same card and engine)"]
  end

  subgraph Edge["Edge Worker"]
    DO["SessionDO: reviews, snoozes, corrections,<br/>policies, and the recap, then<br/>session.sealed, its last event"]
    Flush["Flush consumer: appends the log, then<br/>an audit row per review and<br/>one signed checkpoint"]
  end

  subgraph Web["Web Worker"]
    Routes["Review and correction routes:<br/>the session's lock, then only<br/>once Postgres holds session.sealed"]
    Repair["The inbox loader's repair path"]
  end

  PG[("Postgres: session_events and projections,<br/>audit_log chained by a trigger,<br/>audit_checkpoints")]

  Tray -->|"review, snooze, correct<br/>over the socket, until the seal"| DO
  DO -->|"Queue"| Flush
  Flush --> PG
  Inbox -->|"after the seal"| Routes
  Tray -.->|"refused with sealed:<br/>the same review ids"| Routes
  Routes -->|"events, audit rows,<br/>one signed checkpoint"| PG
  Repair -->|"sealSessions (RPC)"| DO
  Repair -.->|"for a session SessionDO no longer holds:<br/>session.sealed, by web"| PG
```

| Where a session is | Who writes its log | What the client does |
|---|---|---|
| Live, before `end` | `SessionDO` | The tray reviews over the socket |
| Ended, not sealed: 60 s after `end` or the last write after it, at most 30 minutes (targets) | `SessionDO`: reviews, snoozes, corrections, usage, metrics, the recap | The tray keeps working; the inbox shows the debrief as "Finishing" |
| Sealed: `SessionDO` has written `session.sealed` | Nobody: `SessionDO` refuses every write with `sealed` | The tray hands its reviews to the web route, under the same ids |
| The seal reached Postgres | The web Worker, under the session's advisory lock | The inbox reviews, snoozes, and corrects |

1. **The card** ([ADR-0035](adr/0035-the-review-inbox.md)). One card, in the inbox, the capture tray, and the pilot. `tierOf` reads each proposal's flags and decisions into loud (amber, a first-person line written from a template, kept out of "accept all" and policies), quiet (a short note, or "matched by sound" beside the record's name), or none. Updates show the CRM's value when the rep spoke beside its value now, with three values when the CRM moved since. The inbox is a list with roving focus and focus-scoped single keys (a, e, r, s, c, u, 1–3) that Settings → Review can turn off, and every action is a real button.
2. **A decision** ([ADR-0032](adr/0032-reviews-undo-and-the-seal.md)). A `proposal.reviewed` v3 event records the decision, the record chosen, the mode (single, batch, policy, or system), what the card showed, the review clock's timings, and how the reviewer signed in. A reopen can surface a sync conflict. Undo appends a reopen event, and the outbox waits for the approval’s `syncEligibleAt` timestamp. "Accept all" takes only unmarked cards, as one batch with one undo.
3. **Two writers, never at once** (ADR-0032, diagram above). `SessionDO` seals after its grace, and the web Worker writes nothing until Postgres holds the seal, under the same lock the flush takes, so no seq is claimed twice. The inbox's loader asks the edge Worker to seal sessions whose seal never came.
4. **The audit chain** ([ADR-0033](adr/0033-tamper-evident-approvals.md)). A `BEFORE INSERT` trigger chains every `audit_log` row per workspace with SHA-256, and the Worker that wrote a request's review rows signs the chain's head with Ed25519: the web Worker for the routes, the flush consumer for the socket. The key is a secret on both Workers; without it, reviews fail closed. An account export carries the chain, its checkpoints, and the public keys, and `db:audit-verify` checks it offline. Tamper-evident, not non-repudiation.
5. **Approval policies** ([ADR-0034](adr/0034-approval-policies.md)). Per workspace and type, versioned, changed only after a sign-in from the last 5 minutes. `POST /api/sessions` signs the latest version into each session's `start`, and `SessionDO` approves only unmarked, linked proposals a rule names, in the turn's own transaction, naming the policy in the review and on the chain.
6. **Evidence clips** ([ADR-0036](adr/0036-evidence-clips-on-the-device.md)). Each turn's audio, the same recording the second witness uses, encrypted on the device for 24 hours and never uploaded. A field's play button plays the words behind it; every card says why when there's no audio.
7. **The recap** ([ADR-0037](adr/0037-the-recap.md)). Before `end`, the browser requests one recap from the session's selected provider and includes its result in the message. Code locates every sentence's quotes in the transcript and drops a sentence with none, before the seal.
8. **Corrections and follow-up questions** ([ADR-0038](adr/0038-corrections-and-follow-up-questions.md)). c takes typed words, or spoken ones on the capture screen, read by the linker and the normalizers into a proposal that supersedes the card, with no model call and no key: by `SessionDO` before the seal, by the web Worker's route after it. Rules ask for a missing due date, meeting date, or amount.
9. **The gates** ([ADR-0031](adr/0031-eval-harness-v1.md), [ADR-0039](adr/0039-review-time-evaluation.md)). CI's `checks` job holds the tiers to their budgets (loud at an interim 17%, any card marker at 35%, seeded errors marked at 95%) and runs `eval:recap`; its `ui` job runs the inbox's end-to-end tests with axe in every state, and the scripted reviewer, which decides the review pilot's 40 cards by keyboard and gates their markers, keys, and estimated time. The five-person pilot and the screen-reader passes are the maintainer's.

## Reviewed CRM delivery (Phase 6)

Settings verifies the remote account and its schema and seals the CRM credential for that exact workspace, connection and origin. The mirror commits each bounded page and its cursor together. The inbox compares a field when the rep spoke with its current value. A previewed approval binds the provider, destination, target and plan in the same transaction as the job. [Connections](adr/0043-crm-connections.md) · [Mirror](adr/0045-crm-mirror.md) · [Review](adr/0046-sync-review-surfaces.md)

After the undo window, the outbox records each write intent and receipt. Twenty enforces client-assigned IDs. HubSpot and Attio require verified unique fields for record upserts. Their native activities recover by marker and parent association. An inconclusive lookup keeps the job open for verification. A personal HubSpot grant restricts delivery to the authorizing owner's reviewed creates and activities. [Outbox](adr/0040-the-sync-outbox.md) · [Provider authorization](adr/0051-provider-connections.md)

## Repository layout

Phase 1 set up `apps/web`, `apps/edge`, `packages/{core,db,tokens,ui,tsconfig}`, and `lab/`; the Fumadocs site was cut. Phases 2–4 added `packages/{events,keys,demo-crm,voice,agent,understanding,evals}`. Phase 5 added no packages: new subpaths (`@earshot/understanding/{tiers,correct,followups}`, `@earshot/agent/{recap,link-context}`, `@earshot/voice/evidence`, `@earshot/evals/{recap,pilot}`) and `docs/pilot/`. Phase 6 added `packages/crm` for the SDK, native adapters, conformance fixtures and outbox. The mobile app is planned for Phase 9. See the README for the layout.
