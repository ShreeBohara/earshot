# ADR 0048. Run session provider calls on the device

## Status

Accepted for Phase 6. This implements the device-key release condition in [ADR-0047](0047-beta-sync-release-gates.md). Provider access, defaults and rate limits were corrected on December 21, 2026, after the first measurements against the real providers. Before that, the browser half was tested only against stand-ins, which hid that two provider addresses refuse browsers.

## Decision

The browser calls its configured AI provider directly for turn extraction and the end-of-session recap. The key stays in device storage and the provider authorization header. SessionDO receives bounded tool arguments or a fixed failure code, a transcript fingerprint, attempt count, elapsed time and reported token counts. It accepts no provider credential slot. A legacy client sending a key receives a generic bad-message response. The Worker logs only the failure category.

The fingerprint covers the session ID, turn ID (null for a recap), provider and model, recap lens and exact ordered utterance IDs and text. SessionDO reconstructs it using its SQLite log and checks the model against the original session-start event and price table. Turns use only their biased utterances. The recap uses nonblank biased utterances for the whole session. Missing or mismatched turn bindings fail before any event or usage write. An invalid recap binding records a failed recap so the session can still seal. A hash shows which input a report refers to. A device that owns the transcript can compute it.

The Worker parses the raw tool schema, finds evidence in the stored words, resolves CRM records, generates IDs and runs the existing normalizers, risk tiers and signed approval policy. Recap quotations pass the same transcript checks as recorded evaluations. A model response cannot supply approval decisions, durable record IDs, final evidence spans or a charge amount. Completed messages and turns are idempotent. Replaying the persisted session log never invokes a provider.

## Provider access and existing vault entries

Settings checks credentials from the device. A provider refusal prevents saving the credential. When a check can't be done, Settings lets the user explicitly keep an unchecked key on this device. The browser opens Deepgram’s fixed speech socket and sends optional witness audio to Groq. The former Earshot validation, vault-write and speech-token endpoints return HTTP 410. Owners of legacy vault entries can list their metadata and delete them. The hosted provider and real-device checks still require the owner.

A debrief needs one speech key and one model key. Settings and the capture screen offer only providers the app can run on: Deepgram for speech (Nova-3 is the default, Flux the alternative), Groq or Anthropic for the model. A key saved for any other provider stays listed and removable, with the reason it isn't used.

What each address allows, measured with keyless CORS preflights on December 21, 2026:

| Address | Used for | From a browser |
|---|---|---|
| `api.deepgram.com/v1/listen` (POST) | Key check | Allowed, and a refused key is a readable 401 |
| `api.deepgram.com/v1/listen`, `/v2/listen` (WebSocket) | Speech | No preflight applies. The key travels as the `token` subprotocol, which Deepgram documents for `/v1/listen` only |
| `api.deepgram.com/v1/projects`, `/v1/auth/*` | Nothing now (the former key check) | Refused: 405 without CORS headers |
| `streaming.assemblyai.com/v3/token` | Nothing now | Refused: 405 without CORS headers, in every region |
| `api.groq.com/openai/v1/*` (chat, models, transcriptions) | Model, key check, second witness | Allowed. Error responses don't expose `Retry-After` |
| `api.anthropic.com/v1/*` (messages, models) | Model, key check | Allowed with `anthropic-dangerous-direct-browser-access` |

Two consequences:

- **AssemblyAI isn't offered.** A browser can't put a key in a WebSocket header, and AssemblyAI's temporary-token endpoint refuses browsers. The alternative is a relay on Earshot's server, which would see the key. Its adapter stays for when AssemblyAI allows browsers. Its key check passes from a browser, which is why the gap went unnoticed.
- **Deepgram's check asks it to transcribe nothing.** Its management API refuses browsers, so the check posts an empty body to `/v1/listen`. A refused key gets a 401. Anything else in the 4xx range, apart from 402, 404 and 429, is a complaint about the missing audio and means the key was accepted. The accepted case is inferred until a real key confirms it.

`pnpm --filter @earshot/web check:providers` repeats these measurements for every address the browser code calls, reading the addresses and headers from that code. The `provider-access` workflow runs it nightly and by hand, never on pull requests.

## Cost and failure handling

The device owns provider timeouts, bounded retries and the decision to start another paid call. A submitted result can be resent without repeating its provider request. SessionDO applies its dated model price table to the device’s reported token counts and records the estimate with `measurement: "device_reported"`. These counts can be incomplete or fabricated. Aggregate counters can also differ from a provider invoice that tiers each attempt separately. Historical usage events retain their original shape on replay. A browser that disappears before it reports a completed call can leave the server meter short of the provider’s charge.

A provider's rate limit is waited out rather than counted against the call's deadline: up to 90 seconds in total, for as long as the provider asks, read from the error's message where the header isn't exposed, and 20 seconds when nothing says. The turn's words reach SessionDO before the model is called, so only its suggestions wait. The capture screen says so, ending the debrief waits too, and the browser asks before closing the tab. A longer wait, such as a daily limit, fails the turn at once with its words kept.

Groq admits a request by its prompt plus the output cap it asks for, against 8,000 tokens a minute on the free plan. The former cap of 8,192 alone was over that limit, so a free key would have been refused on every turn. The caps are now 3,072 for a turn and 2,048 for a recap.

Reports have a 48 KiB raw-JSON limit within a 64 KiB frame, at most six reported attempts, bounded counters and latency, and a fixed error vocabulary. Browser or provider failures produce the existing turn and recap outcomes, including timeout for the recap deadline. An end without a recap report retains the existing skipped outcome. Production bundles exclude both provider endpoint strings and development cassettes. E2E capture can read committed fixtures from the development Worker and submit them through the same socket.
