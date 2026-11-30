# ADR-0042. Twenty as the reference CRM

## Status

Accepted for the self-hosted Twenty v2.63.0 adapter. The release gates and owner checks are tracked in [ADR-0047](0047-beta-sync-release-gates.md).

## Decision

The adapter sends a deterministic UUIDv4 derived from the approved write marker for every create, including note and task targets. On a collision it reads the intended ID and checks its identity. A CRM that refuses client IDs cannot safely replay this adapter's creates. A search for a matching name or body can miss an accepted request.

A company, person or opportunity is a record. A note or task links to its target through a separate provider record with its own deterministic ID. Meetings use notes. The common planner and the dry run describe both requests. The adapter checks the existing currency before changing a deal amount and supports USD amounts. Twenty exposes separate read and update requests, so another writer can change the deal between them.

Backfill and polling page through the three record kinds in modification order with a bounded overlap and a stable tie break. The default API query omits soft-deleted rows. The mirror must treat an absent page entry as inconclusive. A workspace API key identifies its workspace, and has no user attribution.

## Verification

`pnpm --filter @earshot/crm test:twenty` runs against one disposable loopback Compose stack and removes its volumes. The three suites exercise provider conformance, an approval reaching its company after its undo window, and 200 approvals under injected faults. The chaos test enumerates new notes, tasks and their associations independently of the adapter, checks their exact IDs, and publishes counts in the CI job summary. The approval test injects the connection source and runs a scripted extraction and review over PGlite. The browser and connection-management path has a separate release gate.

The Docker conformance run exercises 48 cases. Fourteen require deterministic request snapshots, fault injection or unavailable provider capabilities. The adapter fake covers request snapshots and faults, and the real chaos test covers replay. The checked-in Compose file names the supported application version. Re-run these gates before changing it.
