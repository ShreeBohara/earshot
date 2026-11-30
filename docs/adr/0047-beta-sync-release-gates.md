# ADR-0047: Prove the reviewed write in Twenty before enabling hosted CRM sync

## Status

Accepted November 29, 2026. Applies to the Phase 6 release plan. ADRs 0040–0046 are reserved for its work packages. This records acceptance criteria. The implementation and evidence are tracked in [STATUS.md](../../STATUS.md).

## Context and problem

The release gate requires a reviewed change in Twenty and HubSpot, zero duplicates under faults, and conformance for three adapters. At handoff, the demo SDK has pull-request CI, the outbox has a simulator, and the Twenty adapter is unfinished. The SDK reads a monetary amount without its normalized currency. The Twenty branch encodes that amount as USD. An outbox step can also rebuild a plan from a mapping that changed after claim, or reopen a conflict after an earlier write landed. An imported sample can select a workspace's active connection for a new record.

## Considered options

- Build all adapters first and evaluate the real path together.
- Use a hosted integration service for orchestration and provider authentication.
- Keep the existing reviewed-proposal boundary, prove it against one local CRM, then add provider capabilities as each passes the same tests.

## Decision

Use the third option. A disposable local Twenty instance can demonstrate the external effect at zero cost without a hosted account. A hosted service would add a credential custodian and would still need provider-specific evidence for replay. The current Workflow orchestration already supports deterministic tests and a local runner. Cloudflare steps can replay external calls. [Cloudflare Workflow rules](https://developers.cloudflare.com/workflows/build/rules-of-workflows/)

1. Fix currency handling before integrating the SDK. Preserve the approved unit or refuse a write with an unsupported currency. Check the rendered request and the resulting amount.
2. Bind a sync to its approved destination and plan across attempts, including association targets. Demo samples must stay in the demo. After a partial write, retain confirmed outcomes and stop a fresh review from repeating them.
3. Permit unattended replay of a create only when the provider enforces a stable identity or the result is otherwise conclusive. A timeout followed by an empty search is inconclusive. Persist that state, reconcile by reading the record and its associations, and show it in the review UI. The Twenty gate must inspect the resulting external objects.
4. Keep HubSpot's date-versioned API and Attio's matching-attribute upsert for supported records. HubSpot documents search indexing delay. Attio's native notes have a create endpoint, and custom activity definitions require a paid plan. Validate capabilities per object on the intended plan. Keep the roadmap's three-adapter gate. [HubSpot release](https://developers.hubspot.com/changelog/fall-2026-spotlight) · [HubSpot search](https://developers.hubspot.com/docs/api-reference/latest/crm/search-the-crm) · [Attio upsert](https://docs.attio.com/rest-api/endpoint-reference/records/upsert-a-record) · [Attio notes](https://docs.attio.com/rest-api/endpoint-reference/notes/create-a-note) · [Attio activity plans](https://attio.com/help/reference/managing-your-data/create-and-manage-activities-and-schemas)
5. Exercise setup, review, sync status, conflicts and recovery through the product before widening provider coverage. Test keyboard focus and announcements, light and dark themes, reduced motion, narrow screens and timings on a repeatable fixture. Keep the pilot thresholds and broader Phase 10 performance budgets with their existing owners.
6. Apply the owner's device-only AI-key rule at the Earshot network boundary. ADRs 0009 and 0021 document existing paths that send user keys to Workers and optionally store them. Gate hosted capture on removing those paths, including validation, minting, extraction and recap. Requests from the device directly to the chosen provider are in scope. CRM authentication uses separate credentials. Verify with synthetic keys and check the server's evidence and approval validation independently.

## Consequences

The local suite can establish Twenty behavior and exercise failure recovery without provider accounts. A provider without an enforceable key can leave an operation awaiting verification. The UI and the release report must make incomplete delivery visible. Hosted HubSpot G1 and the Attio live check still require owner authorization. No release tag or deployment follows from an offline pass alone.

## WP10 verification kit

Synthetic HTTP scenarios verify at zero cost that each adapter sends the approved note to the selected company and reads back the exact text and link. A lost acknowledgment tests recovery without a second create. HubSpot and Attio also hide the committed note from reconciliation before returning it, to verify that an empty read leaves delivery unresolved. Capturing a live exchange requires separate owner authorization and sanitization of credentials, record data and identifiers before retaining a fixture.

The owner-run sandbox smoke verifies the adapter's note write and readback. Full HubSpot G1 still requires the capture, review, approval and outbox path through the product, with the note confirmed on the intended sandbox record. [WP10 runbook](../crm-live.md)
