# Earshot

Earshot is the open-source, verifiable voice layer for your CRM. Say it once, check it in seconds, sync it with proof.

## Status

**Earshot v2 has a working capture, review and CRM write-back loop.** The local release gates pass. Hosted CRM acceptance, deployment verification and the invite-only release decision await the owner. [Current release evidence](STATUS.md#phase-6-gate-evidence)

- **Foundations (Phases 1–2):** the monorepo, CI, the workflows that would deploy it (nothing is hosted yet), a design system, sign-in, workspaces under row-level security, the event store, and on-device AI key storage.
- **Capture (Phase 3):** push-to-talk and hands-free capture in the browser, speech-to-text streamed straight to Deepgram on your key, a Durable Object per session, and proposals extracted by Claude or Groq on your key.
- **Understanding (Phase 4):** the model quotes the names it heard, and a deterministic, calibrated entity linker resolves them to CRM records, asking when it isn't sure. Dates and amounts are re-read from the words. An optional second witness, Groq's Whisper on your key, flags names the keyterm-biased transcript may have misheard.
- **Trust (Phase 5):** a keyboard-first review inbox, where each card shows the words behind every field and marks only what needs a look, with "accept all" for the rest. Undo, approval policies you set per type and field, and a tamper-evident audit trail: every decision hash-chained and signed. The words behind a field can be played back from your own device for 24 hours. A recap after each debrief quotes you in every sentence, and you can correct a card by typing the right value, or by saying it while the debrief is live.

- **CRM sync (Phase 6).** Preview the exact write, approve it, follow its delivery and resolve a changed field from the inbox. The adapters support Twenty, HubSpot and Attio. The first two have written to a real workspace, and Attio only to a stand-in so far. [Connect a CRM](docs/beta-hosting.md#verify-capture-and-crm-from-the-product) · [Sandbox checks](docs/crm-live.md)

CI exercises capture through review and delivery to a disposable Twenty workspace. A separate fault test inspects the resulting records and associations. Other offline gates cover entity linking, proposal evidence and recap quality on synthetic debriefs, keyboard-only review and automated accessibility. Hosted provider checks, the five-person review pilot and manual screen-reader passes await the owner. [Roadmap](ROADMAP.md)

## What it will do

A rep walks out of a meeting and talks for under a minute. Earshot turns that into CRM changes a person can check quickly. The loop has five steps:

1. **Capture.** Take the rep's own debrief by voice, in the browser and later in a phone app. By default it records the rep, never the prospect.
2. **Understand.** Turn the words into typed proposals linked to real CRM records: notes, tasks, contacts, deal updates, and commitments.
3. **Verify.** Show each field next to the words that justify it. Flag names that may be misheard, using two transcripts, one biased toward CRM names and one not.
4. **Sync.** Write approved changes to the CRM (Twenty, HubSpot or Attio), exactly once.
5. **Remember.** Keep account timelines, commitments, and pre-call briefs.

## Principles

- **Rep-only by default.** No prospect recording unless an explicit, announced mode is on.
- **Nothing touches the CRM without approval.**
- **Every field has evidence:** the words, the time, the confidence.
- **Trust the literal words, and verify with two witnesses.**
- **BYOK, always.** Users bring their own keys. There is never a hosted key.
- **Open source, and meant to be self-hosted** on inexpensive infrastructure. That gets its guide in Phase 10.
- **Evals before features.** Every prompt or model change is measured.
- **Fast and accessible.** The bar is WCAG 2.2 AA and interactions under 200 ms. CI checks the part a machine can check. Nobody has measured it in daily use yet, or gone through it with a screen reader.

## Documentation

- [STATUS.md](STATUS.md): where the project stands, the work in progress, and what's next
- [ROADMAP.md](ROADMAP.md): the ten phases, their gates, and the release plan
- [docs/architecture.md](docs/architecture.md): the system, the Phase 1 deployment, the understanding pipeline, and the trust layer
- [docs/adr/](docs/adr/README.md): architecture decision records
- [docs/threat-model.md](docs/threat-model.md): the threat model (v1.5)
- [docs/pilot/](docs/pilot/consent.md): the review pilot's consent, pre-registration, and protocol
- [CONTRIBUTING.md](CONTRIBUTING.md): how to set up and contribute
- [SECURITY.md](SECURITY.md): how to report a vulnerability

## v1

v1 was a hackathon build: a rep talked to a realtime voice agent during a call. It is frozen at the tag `v1.0-hackathon` and on the branch `v1`. Its hosted demo is offline. [docs/v1-retrospective.md](docs/v1-retrospective.md) explains what v1 was, what was wrong with it, and what v2 does differently.

## Quick start

You need Node 26 (pinned in `.nvmrc`) and pnpm 12. See [CONTRIBUTING.md](CONTRIBUTING.md) for the full setup, including uv for the Python lab.

```bash
nvm use
pnpm install
pnpm dev
```

## Repository layout

```text
apps/
  web/            Next.js 16 app, deployed to Cloudflare Workers via OpenNext
  edge/           Hono Worker that owns the Durable Objects (one SessionDO per session)
packages/
  core/           Zod contracts, exported as JSON Schema
  db/             Drizzle schema, migrations, client, the audit chain
  events/         The event store: payload registry, upcasters, projections, replay
  keys/           BYOK keys: on-device storage, browser-direct validation, legacy vault cleanup, redaction, the audit signer
  voice/          The browser voice runtime: capture, speech-to-text, the second witness, evidence clips
  agent/          The turn pipeline: the extractor and its LLM adapters, then understanding; the recap
  understanding/  Names, the entity linker, the witness comparison, the normalizers, tiers, corrections
  crm/            Provider adapters, request previews, durable write delivery and conformance tests
  demo-crm/       A deterministic demo CRM with deliberately confusable names
  evals/          The eval harness: debriefs, cassettes, the confusable-name set, gates, the pilot kit
  tokens/         Design tokens and the theme generator
  ui/             shadcn/ui on Base UI, plus Storybook
  tsconfig/       Shared TypeScript configs
lab/              Python (uv): generated Pydantic contracts, the speech renderer, tests
scripts/      Repository scripts
docs/         ADRs, architecture, threat model, the pilot's paperwork, v1 retrospective
.github/      Workflows, CODEOWNERS, templates
```

## License

[MIT](LICENSE)
