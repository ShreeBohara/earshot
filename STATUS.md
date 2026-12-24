# Status and plan

This file says where Earshot stands and what comes next. Any agent or person picking up the work starts here.

**Offline release evidence verified on main at `9c01df107`. Phase 6 passed its $0 gates. HubSpot G1 passed against a real developer test account. The owner deferred the authorized Attio live check until work-email verification. Hosted verification and the beta decision remain with the owner.** This file can lag behind the repo, and when they disagree, the repo wins. Check `git log origin/main`, `gh pr list`, and the branches before you rely on it.

## What Earshot is

Earshot is an open-source, bring-your-own-key sales-debrief app.
- A rep talks for a minute after a call, and Earshot turns that into proposed CRM changes, each quoting the rep's words as evidence.
- Every CRM write requires the rep’s approval or an approval under a policy the rep configured.

The core loop is capture, understand, verify, sync, remember. [AGENTS.md](AGENTS.md) maps the code, and [ROADMAP.md](ROADMAP.md) has the ten phases.

The stack:
- pnpm and Turborepo;
- Next.js 16 on Cloudflare Workers through OpenNext;
- a Hono edge Worker with one Durable Object per session;
- Postgres with row-level security (Neon in production, PGlite in development);
- Better Auth;
- a Python lab for evals and research.

The local account timeline can quote an explicit budget approver and a direct “went out” delivery with an exact, elapsed date. A review of the initial probes found two March turns that claimed completed deliveries in May. The updated reader abstains on both. [Corrected probe evidence](packages/evals/memory/timeline.v1.results.md)

## How to pick this up

1. **Read** this file, then [AGENTS.md](AGENTS.md) (the map, commands, gates, and conventions), then your phase in [ROADMAP.md](ROADMAP.md) and the ADRs it names in [docs/adr](docs/adr/README.md).
2. **Check the live state:** what's merged, which PRs are open, and which branches hold work in progress (below).
3. **Think before you build.** This file says what the project intends, not how to do it.
   - Before a phase or a sizeable piece of work, check the day's tools, versions, prices, and limits.
   - Look for a better way: a newer library, a service, an open-source repo, or a simpler design.
   - Then decide what's best for the project, and record the decision and its reasons in an ADR.
   - When the code, a measurement, or better information disagrees with a plan, change the plan.
4. **Keep the rules that don't change:**
   - Users' AI keys stay on their device. The browser calls the selected provider directly, so Earshot offers only providers that allow it: Deepgram for speech, Groq or Anthropic for the model. [ADR-0048](docs/adr/0048-device-provider-calls.md) CRM credentials have a separate lifecycle.
   - Development costs $0: mocks, model answers made in advance (cassettes), PGlite, and the demo CRM.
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
| 6. Real CRM sync | The $0 gates and live HubSpot G1 passed. The authorized Attio live check is deferred until the owner verifies workspace access. Hosted verification and the beta decision remain pending. |
| 7. Memory, commitments, and briefs | Restarted on December 19, 2026 with a new reader design: a model on the user's key reads the account's debriefs, and code checks every citation ([ADR 0057](docs/adr/0057-model-reader-with-checked-citations.md)). The rule-based reader it replaces scored 85/200 on the frozen benchmark, with 45/160 fully supported answers. A fresh 200-question benchmark is frozen for the gate, which stays open until live runs measure the reader. |
| 8 to 10 | Not started |

Hosted Earshot verification remains pending. Each phase's status note in [ROADMAP.md](ROADMAP.md) says what shipped, what was cut or moved, and what's still to run.

The first debrief on real keys ran on December 21, 2026 (Deepgram and Groq), and none of its three cards was ready to accept. The words now name a card's record when the model doesn't, deal stages reach the speech engine and the model, a doubtful word beside a value no longer marks it, and each rejected model answer's reason is recorded. [Decision](docs/adr/0060-names-stages-and-doubt.md)

The second real debrief heard "closed won" and lost it in a note, and asked about a deal of the open account. A stage the rep says is now asked about when no card carries it, and such a deal links, marked "matched in context". Tested on those sentences offline; whether the model follows the new instructions needs another real debrief. [Decision](docs/adr/0063-spoken-stages-and-the-open-accounts-deal.md)

The second real debrief, the same day in hands-free, split one line of the script into three turns, because Deepgram's end of turn landed while the rep was already talking again. The engine now keeps a turn open when the rep is talking again or the words read as unfinished. Replayed with that run's timing, the line is one turn. [Decision](docs/adr/0061-when-a-hands-free-turn-ends.md) Hands-free also asks "All done?" when the rep says so or goes quiet, and stops listening after a little more quiet; only the rep ends a debrief. [Decision](docs/adr/0062-all-done-and-quiet-listening.md) In a third real debrief the same script came out as four turns, as written. The next debrief now starts the way the last one was talked, and the words under the microphone button claim to listen only while it does; checked with the fake providers only. [Decision](docs/adr/0065-remember-how-the-rep-talks.md)

The third real debrief's three cards were all right. A question about a deal's amount now goes when another card gives it, and a card two readings disagree on no longer shows percentages. The second witness still asks when it hears another first name: the exception was measured and let a wrong person through. It no longer asks because of a possessive only one reading has ("Priya Nair's"). [Decision](docs/adr/0064-answered-questions-and-two-readings.md)

The first eight scripts on real providers (December 22, 2026) lost four turns to Groq: three to answers it refused for a left-out field, one to its rate limit. Groq is now asked for strict structured output, an answer whose only fault is an empty field, left out or given as an empty object, is read as it is, and a turn remembers across a rate limit why its last answer was refused. Groq takes the strict request, but still refused 11 answers in the first quick check, apparently for such objects; reading them is tested offline only. [Decision](docs/adr/0066-strict-answers-from-groq.md)

The same run made some cards of the wrong kind: a price and a promise in notes, one debt as two cards, a wanted call as a meeting. The model now has a rule for each close call, and code settles only what a card's own quoted words decide. Tested offline; whether the model follows the rules needs another live run. [Decision](docs/adr/0067-the-right-kind-of-card.md)

Groq now holds less room for each answer (1,024 tokens, not 3,072), so on the free plan a card that waits for the limit should start up to 15 seconds sooner. That is arithmetic, not a measurement: the next live run will show it. [Decision](docs/adr/0068-reserve-less-room-for-groq.md)

A rep can also choose the call's account before talking, on the start screen or from the account's page, and give a card without a record one in Capture or the Inbox. Checked with the fake providers only. Decisions: [ADR-0035](docs/adr/0035-the-review-inbox.md), [ADR-0038](docs/adr/0038-corrections-and-follow-up-questions.md)

Before anybody but the owner can reach a hosted copy, it has to be safe for them (from December 23, 2026). Only invited people can create an account there. [Decision](docs/adr/0072-invite-only-accounts.md) Saved AI keys belong to the person who saved them, so the next one to sign in on that browser finds none, and deleting an account removes its keys there. [Decision](docs/adr/0073-saved-keys-belong-to-a-person.md) A page runs only Earshot's own scripts and calls only Earshot and the AI providers in use, so a script that gets into a page can't run or send a key away. [Decision](docs/adr/0074-content-security-policy.md) Without an account, only the landing page, the demo and the sign-in page open, and search engines are asked not to list them. A page that breaks, or isn't there, says so in Earshot's own words, with a way on and never the cause, and a debrief that's running carries on. The replay demo says that it's a made-up example, and shows no cost, speed or AI provider, because none was ever measured or used for it. All of it is tested locally and in CI, not on a real deployment.

A hosted copy also has to cost little while nobody uses it (from December 23, 2026). The database used to be opened every minute, so it could never sleep. Now Earshot looks for lost deliveries and CRM changes every minute only while somebody is there, and otherwise once an hour. Tested with simulated outages, not on a real deployment. [Decision](docs/adr/0075-let-the-database-sleep.md)

Real HubSpot and Attio accounts come next (from December 23, 2026). The local copy of either CRM never said which company a person or a deal belongs to, so their account pages were empty and names weren't matched inside an account. It does now, also for accounts that are already connected. Tested with stand-ins made as strict as the providers' documentation, not on a real account. [Decision](docs/adr/0080-contacts-and-deals-name-their-company.md)

### Phase 6 gate evidence

| Gate | Observed outcome | Evidence |
|---|---|---|
| G1 · Twenty | Chromium connected a disposable Twenty v2.63.0 workspace, captured a turn with scripted speech and model responses, opened the sealed inbox, previewed and approved a note. Twenty stored one note and one association to the intended company. Duplicate approval and reload left the count at two attempted HTTP mutations. | [Twenty browser and chaos CI · PR head df0ad7a5](https://github.com/ShreeBohara/earshot/actions/runs/46386006356/job/141736373135) · [Browser fixture](apps/web/e2e/twenty/capture.spec.ts) |
| G1 · HubSpot | HubSpot G1 passed on November 30, 2026 at 15:45 UTC on `0ce9706a1f8a`. A local Earshot stack used one scripted capture turn and a workspace Service Key against a real Free developer test account. One approval created one outbox job and the card showed **Synced**. Independent HubSpot readback confirmed one native note with the approved text and one association to the intended synthetic company, which started with zero activity. | [Connection UI CI · PR head 64b9ec28](https://github.com/ShreeBohara/earshot/actions/runs/46383692133/job/141728678892) · [Provider route CI · PR head 64b9ec28](https://github.com/ShreeBohara/earshot/actions/runs/46383692133/job/141728679073) · [Route test](apps/web/test/vendor-connection-routes.test.ts) · [Sandbox evidence and procedure](docs/crm-live.md#full-hubspot-product-g1) |
| G2 · duplicate prevention | Under lost replies, repeated requests and rate limits, 200 approved jobs completed. A separate query against Twenty found exactly 100 notes, 100 tasks and 200 links to the expected companies. | [Twenty browser and chaos CI · PR head df0ad7a5](https://github.com/ShreeBohara/earshot/actions/runs/46386006356/job/141736373135) · [Fault suite](packages/crm/test) |
| G3 · adapter contracts | Twenty, HubSpot and Attio pass the shared suite on their HTTP fakes. The pinned Twenty server also passes its 48 applicable cases. Fourteen cases exercise fake-only conditions or capabilities unavailable on that server. Six additional dry runs check the approved payload and parent, including recovery after a dropped response. | [HubSpot checks · PR head 4cdadd08](https://github.com/ShreeBohara/earshot/actions/runs/46371889899/job/141690396666) · [Attio checks · PR head 45379c8c](https://github.com/ShreeBohara/earshot/actions/runs/46377459700/job/141708237664) · [Owner kit checks · PR head d9f596ac](https://github.com/ShreeBohara/earshot/actions/runs/46380686409/job/141718944654) |
| Review and recovery | Settings verifies the destination. The mirror reads changes every five minutes while somebody is there. For an external CRM, draft and Reviewed previews identify the provider and remote account. Approval binds the exact request. Retry retains completed steps. Reopen surfaces a changed CRM value. An inconclusive lookup after a native activity write leaves the job awaiting verification. | [Mirror checks · PR head 6938dc0e](https://github.com/ShreeBohara/earshot/actions/runs/46374535236/job/141698850546) · [Inbox UI CI · PR head 0e794afb](https://github.com/ShreeBohara/earshot/actions/runs/46369502460/job/141682804789) · [Write and review rules](docs/adr/0046-sync-review-surfaces.md) |
| Device keys and hosted readiness | Synthetic credentials exercised direct provider calls, fixed destinations and key-free Earshot requests. Offline provisioning checks cover both Workers and their shared audit signer. On December 21, 2026, keyless preflights and one made-up key measured what the real providers allow from a browser. AssemblyAI refuses them, so debriefs use Deepgram for speech, and a nightly check repeats the measurement. A debrief on real AI keys, deployed CRM delivery and signed checkpoints from both Workers still need evidence. | [Device capture UI CI · PR head 9a7893e5](https://github.com/ShreeBohara/earshot/actions/runs/46379418063/job/141714650447) · [Deployment preflight CI · PR head 361fecbf](https://github.com/ShreeBohara/earshot/actions/runs/46386390084/job/141737694446) · [Hosting guide](docs/beta-hosting.md) |

On the combined feature tree `bb38888fe`, regenerating contracts produced no tracked changes. Biome, all 19 typecheck and build tasks, and all 15 test tasks passed with the Turbo cache disabled. The Phase 5 pilot set, pre-registration and KLM baseline matched the handoff revision.

The UI checks cover keyboard focus, light and dark themes, narrow viewports, reduced motion and automated accessibility in the exercised states. Chromium Event Timing measured twelve clicks on the same narrow-screen fixture in each run. The inbox PR run had a p75 upper bound of 32 ms and a 72 ms maximum. The combined release run had a p75 upper bound of 24 ms and a 56 ms maximum. Chromium reports events from 16 ms upward. Field INP and the manual screen-reader runs remain unmeasured. [Repeatable Chromium fixture](apps/web/e2e/inbox/sync-review.spec.ts)

### Execution plan and decisions

| Step | Result |
|---|---|
| 1. Correct the adapter SDK before widening writes. | An unsupported currency stops before the request. The original USD and historical amount paths are covered. [SDK review](https://github.com/ShreeBohara/earshot/pull/72) |
| 2. Make approval and replay safe. | The outbox binds the approved plan, destination and target, keeps per-step receipts and isolates imported samples in the demo. Job loading uses a tenant-scoped read-only transaction. [Outbox](https://github.com/ShreeBohara/earshot/pull/75) |
| 3. Prove one external write all the way through the product. | The local Twenty gate found a gap between the development queue and PGlite, and a placeholder ID in a previewed association. The product now uses its transactional writer and the preview matches the actual requests. [Twenty adapter](https://github.com/ShreeBohara/earshot/pull/76) · [Browser gate decision](docs/adr/0050-local-session-flush-and-twenty-browser.md) |
| 4. Integrate setup, mirroring and review. | Connection changes require recent sign-in. Incremental polling preserves the value at speech time. Cards show the proposed request, delivery, conflicts and recovery. [Settings](https://github.com/ShreeBohara/earshot/pull/77) · [Mirror](https://github.com/ShreeBohara/earshot/pull/79) · [Review](https://github.com/ShreeBohara/earshot/pull/78) |
| 5. Add native HubSpot and Attio adapters and owner verification. | Verified unique attributes support record upserts. Native notes and tasks use marker and parent readback. Personal HubSpot authorization is scoped to the authorizing owner's reviewed creates and activities on an already verified portal. Shared polling resumes when a workspace Service Key is restored. The owner kit exercises all three adapters offline. [HubSpot](docs/adr/0044-hubspot-adapter.md) · [Attio](docs/adr/0049-attio-adapter.md) · [Provider connections](docs/adr/0051-provider-connections.md) |
| 6. Enforce device-only AI credentials before hosted capture. | The handoff still sent user keys to Workers for validation, minting, extraction and recap. Browser adapters now make those requests, except AssemblyAI's, whose token endpoint refuses browsers. Earshot independently verifies evidence and prices the device-reported usage. Legacy vault entries can be removed. [Device credential boundary](docs/adr/0048-device-provider-calls.md) |
| 7. Review the release evidence. | The local, CI and live HubSpot gate results are above. The owner authorized the Attio run. The owner will handle work-email verification later. Hosted verification still needs owner authorization. The release decision follows the remaining CRM, hosted capture and signed-checkpoint evidence. [Release decision](docs/adr/0047-beta-sync-release-gates.md) · [Threat model](docs/threat-model.md) |

The original SDK, outbox and Twenty branch tips at handoff were `7c29ee6`, `20f63c8` and `c642808`. They remain historical recovery points. Migrations 0019–0024 shipped with the sync contracts, SDK, outbox, connections, mirror and provider authorization. Search beyond the 250-record capture context, webhooks, the mapping UI with manual sync and embeddings were deferred from beta. The adapters derive a default mapping from verified provider schema. [Plan review](https://github.com/ShreeBohara/earshot/pull/74)

The earlier gates continue to run offline. The Phase 4 linking baseline records 313 decisions in 360 mentions and two wrong accounts among those decisions. The Phase 5 scripted reviewer estimates a 6.485 s median. The human pilot and timing budget decisions remain with the owner. [Baselines](packages/evals/baselines/) · [Pilot protocol](docs/pilot/pre-registration.md)

## Phase 7 and later

**Decision (December 19, 2026).** Claude Code took over Phase 7 from Codex. The rule-based reader passes 40 of 71 answerable questions on the nine histories its implementers saw, and 5 of 89 on the twelve they didn't. More rules can't plausibly reach 95% on fresh histories. A model on the user's key now reads the account's debriefs in full context, and code checks every citation before an answer is shown, as the recap does. The rule-based reader is frozen as the keyless baseline. [ADR 0057](docs/adr/0057-model-reader-with-checked-citations.md)

The benchmark so far: a 14-question development seed, then 200 questions on 21 independent histories, frozen before the first run. The first run abstained correctly on all 40 unanswerable questions and supported none of the 160 others. The cross-turn reader then supported 45 of them. Both submissions stay published for comparison. [First run](packages/evals/memory/independent.v1.results.md) · [Cross-turn run](packages/evals/memory/cross-turn.v1.results.md) · [Evaluation decision](docs/adr/0055-independent-timeline-evaluation.md)

The gate's benchmark is fresh.v2: 200 questions on 20 new accounts, written blind to the model reader. Two blind reviewers matched every reference answer, and it was frozen by digest on December 19, 2026. The rule-based reader scores 40/200 on it, all of them abstentions. [Datasheet](packages/evals/memory/fresh.v2.md)

**The plan.** One work package per PR, in this order:

| WP | What it builds | State |
|---|---|---|
| 0 | This decision and plan | Done |
| 1 | The model reader: the prompt, a forced `submit_answer` call, the checks in code, and cassettes. A $0 gate proves the checks catch seeded faults. A live runner has an estimate mode and a budget guard. | Done: CI keeps all 200 reference answers and catches all 67 seeded faults; no live numbers yet ([how to run](packages/evals/memory/model-reader.md)) |
| 2 | Fresh benchmark v2: about 20 accounts with 8 to 10 debriefs each, plausible distractors and about 200 questions, written without access to the reader and frozen by digest | Done: 200 questions on 20 accounts, reviewed blind and frozen; the checks pass 157 of its 160 reference answers ([datasheet](packages/evals/memory/fresh.v2.md)) |
| 3 | Account pages: the timeline read model, the Accounts list, and each account's page with its facts as they changed and cited answers | Done: `/accounts` and `/accounts/[id]`, with sample account histories in Settings → Data ([which turns belong](docs/adr/0058-account-turn-membership.md)) |
| 4 | The commitment ledger: commitments from approved proposals, with due dates, status, kept rate and its own page | |
| 5 | Calendar and briefs: an ICS feed, attendee domains mapped to accounts, a cited pre-call brief, and the Today screen | |
| 6 | Nudges and the daily digest: a pure scheduler, delivery in the app, by web push and by email, and one cron | |
| 7 | Docs: the threat model for calendar fetches and push, the architecture, and the gate report | |

If time runs short, cut in this order: ⌘K with cited answers (the account page keeps its questions), follow-up drafts (moved here from Phase 5), Google and Microsoft calendar sign-in, spoken briefs, and the relationship graph.

**How each gate is measured:**
- **Faithful answers:** the unchanged scorer on v2 needs at least 95% of all questions right and at least 95% of answerable questions right with complete citations. Reports also give faithfulness, the share of given answers that are right and fully supported. This needs live model runs, which wait on the owner (below). Under the current checks the most a reader can score on v2 is 197/200 and 157/160: three answers rest on "fifty-seven five" for 57,500, which the checks can't read, and they stay unchanged until the gate is measured.
- **Briefs under 3 s:** in CI, Playwright times the brief page on a seeded workspace from navigation to rendered brief, and the 95th percentile must stay under 3 s.
- **Nudges:** a fake clock drives a full day, including a daylight-saving change, and each nudge must fire exactly once, on time.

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
- **The loud-card ceiling:** loud cards are 15.05% (113 of 751) against a 15% budget, one card over. CI gates them at an interim 17%.
- **The first real test:** one debrief read aloud on the owner's own Deepgram and Groq keys, then the automated live run. Both are rehearsed at $0 with fake providers, and neither has run on real ones. Together they cost under $0.10 at list price and fit the free plans. [How to run both](docs/live-run.md)
- **Live checks, each needing approval:**
  - Phase 5's recap live check, under $0.01;
  - Phase 4's live smoke-eval baseline, about $0.09 with the prompt cache;
  - Phase 4's second-witness live check, under $0.01;
  - Phase 4's confusion mining on real speech-to-text, under $0.50;
  - Phase 3's provider spike and latency gate, about $1.
- **Hosted verification:** authorize Cloudflare and Neon configuration, a working tester sign-in, the list of invited email addresses and the shared audit signer on both Workers. On the deployed stack, check capture with real AI credentials, approved CRM delivery and exported signed checkpoints from both Workers. Publishing Storybook separately requires the owner’s Chromatic credentials. [Hosting guide](docs/beta-hosting.md)
- **Phase 7's live reader runs:** measuring the model reader on fresh.v2 needs a real AI key, and the runner and benchmark are ready. One 200-question run costs about $0.09 on Claude Haiku 5.5, $0.22 at worst, and every run Phase 7 needs fits under $1 behind a budget guard. A free Groq key can do it at $0, at three or four days per run. The recorded answers then replay in CI at $0. [How to run](packages/evals/memory/model-reader.md#the-gate-run-on-freshv2)
- **Phase 6’s remaining live checks:** the owner will verify a work email later to set up the isolated Free workspace in Attio. The owner approved a temporary credential and one synthetic company note with independent association readback. The native write and readback are pending. Optional personal HubSpot OAuth needs a registered user-level app and its own verification. The owner decides whether to open the invite-only beta after reviewing the live and hosted evidence. [Owner runbook](docs/crm-live.md)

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
- axe in every inbox state in CI;
- the account pages, axe-clean in both themes and usable by keyboard alone (Phase 7 WP3).

**Not built yet:**
- performance budgets in CI (Lighthouse, INP, and bundle size), planned for Phase 10;
- visual regression tests (publishing Storybook waited on Chromatic);
- a ⌘K command palette;
- evidence threads (hover a field, and a line draws to the words it came from);
- the session scrubber;
- the Today screen, which belongs to Phase 7.

**Worth weighing,** for the agent to decide:
- move the performance budgets forward to before v2.0-beta, and measure before polishing;
- extend the Phase 6 keyboard, viewport and timing checks to future screens, including the deferred mapping page;
- run a short audit against the principles above before each release.

## Where else to look

- [AGENTS.md](AGENTS.md): the code map, commands, gates, and conventions.
- [ROADMAP.md](ROADMAP.md): the ten phases, their gates, and each phase's status.
- [docs/adr](docs/adr/README.md): every architectural decision, and why.
- [docs/architecture.md](docs/architecture.md) and [docs/threat-model.md](docs/threat-model.md).
- The owner keeps the detailed phase specs, the original plan, and a fuller Phase 6 handoff (each build agent's brief, PR drafts, and Twenty's bootstrap scripts) outside the repo. ROADMAP.md and this file are their public summary.
