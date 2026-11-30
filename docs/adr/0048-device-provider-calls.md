# ADR 0048. Run session provider calls on the device

## Status

Accepted for Phase 6. This implements the device-key release condition in [ADR-0047](0047-beta-sync-release-gates.md).

## Decision

The browser calls its configured AI provider directly for turn extraction and the end-of-session recap. The key stays in device storage and the provider authorization header. SessionDO receives bounded tool arguments or a fixed failure code, a transcript fingerprint, attempt count, elapsed time and reported token counts. It accepts no provider credential slot. A legacy client sending a key receives a generic bad-message response. The Worker logs only the failure category.

The fingerprint covers the session ID, turn ID (null for a recap), provider and model, recap lens and exact ordered utterance IDs and text. SessionDO reconstructs it using its SQLite log and checks the model against the original session-start event and price table. Turns use only their biased utterances. The recap uses nonblank biased utterances for the whole session. Missing or mismatched turn bindings fail before any event or usage write. An invalid recap binding records a failed recap so the session can still seal. A hash shows which input a report refers to. A device that owns the transcript can compute it.

The Worker parses the raw tool schema, finds evidence in the stored words, resolves CRM records, generates IDs and runs the existing normalizers, risk tiers and signed approval policy. Recap quotations pass the same transcript checks as recorded evaluations. A model response cannot supply approval decisions, durable record IDs, final evidence spans or a charge amount. Completed messages and turns are idempotent. Replaying the persisted session log never invokes a provider.

## Provider access and existing vault entries

Settings checks credentials from the device. A provider refusal prevents saving the credential. When browser access is inconclusive, Settings lets the user explicitly keep an unchecked key on this device. The browser requests AssemblyAI streaming tokens directly, opens Deepgram’s fixed speech socket, and sends optional witness audio to Groq. The former Earshot validation, vault-write and speech-token endpoints return HTTP 410. Owners of legacy vault entries can list their metadata and delete them. The hosted provider and real-device checks still require the owner.

## Cost and failure handling

The device owns provider timeouts, bounded retries and the decision to start another paid call. A submitted result can be resent without repeating its provider request. SessionDO applies its dated model price table to the device’s reported token counts and records the estimate with `measurement: "device_reported"`. These counts can be incomplete or fabricated. Aggregate counters can also differ from a provider invoice that tiers each attempt separately. Historical usage events retain their original shape on replay. A browser that disappears before it reports a completed call can leave the server meter short of the provider’s charge.

Reports have a 48 KiB raw-JSON limit within a 64 KiB frame, at most six reported attempts, bounded counters and latency, and a fixed error vocabulary. Browser or provider failures produce the existing turn and recap outcomes, including timeout for the recap deadline. An end without a recap report retains the existing skipped outcome. Production bundles exclude both provider endpoint strings and development cassettes. E2E capture can read committed fixtures from the development Worker and submit them through the same socket.
