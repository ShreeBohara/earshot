# ADR-0025: LLM adapters on AI SDK 7: providers built per call, per-turn keys, one batch tool, evidence by quotation, AI Gateway optional

## Status

Accepted (2026-11-15). Amended (2026-11-20) by Phase 4 WP8: the prompt sends no CRM list, the tool schema is v2, and the understanding step (ADR-0027) replaces the exact matcher and the risk patterns. See "Amendment: Phase 4" below. Amended (2026-11-20) by Phase 5 WP10: a second call on the same adapters, the session's recap (ADR-0037), on a key that rides on `end`. See "Amendment: Phase 5" below. Amended (2026-12-22): the tool for cards isn't strict on Anthropic. See "Amendment: no strict mode for cards" below.

The browser now makes authenticated provider calls. SessionDO receives typed results and independently checks their evidence. The credential transport described below is historical. [Device provider calls](0048-device-provider-calls.md)

## Context and problem

Phase 3's gate needs a proposal card within 2.5 s of the rep releasing push-to-talk. `SessionDO` turns each turn's final utterances into `proposal.created` events, on the user's own LLM key, which rides on that turn's `turn_end` message and is used for one call (Phase 3 spec, decision 2; ADR-0021). The extraction has to:

- run in workerd, inside `SessionDO`;
- support Claude Haiku 5.5, which has strict tool use, and Groq's gpt-oss-20b, which is cheaper and faster but has no strict tool arguments and can't call tools in parallel;
- give every field evidence (`proposal.created` v1 requires it): the utterance, a character span, an audio window, and a confidence;
- never keep, log, or return the key;
- cost $0 in CI.

## Considered options

- **AI SDK 7 (`ai` 7.0.x with `@ai-sdk/anthropic` and `@ai-sdk/groq` 4.0.x), with the provider built inside each call (chosen).**
- Each provider's REST API called with `fetch`, behind the same interface. Kept as the fallback if AI SDK 7 misbehaved in workerd (spec §8); the smoke test shows it doesn't.
- Cloudflare's `createAI` from `agents/models/ai-sdk`. It adds the `agents` package and an `AI` binding, and a key stored on the gateway wins over the per-request one.
- One tool per proposal type, as v1 had. On Groq that's one round trip per proposal.
- Asking the model for character offsets. Models count characters badly; quoting words is what they do well.

## Decision

`packages/agent` exports a `ProposalExtractor` per provider (`createProposalExtractor`) and `runTurn`, which `SessionDO` calls on `turn_end`.

- **Providers per call.** `extract()` builds `createAnthropic` or `createGroq` from the key it's given, with an explicit `baseURL` (so `ANTHROPIC_BASE_URL` in the environment can't redirect a key), and drops it when the call returns. Nothing at module scope or on the extractor holds a key.
- **One batch tool.** Each turn makes one forced call of `submit_proposals`, whose input is `{ proposals }`; each field is `{ value, quote }`. The JSON Schema meets Anthropic's strict rules (no length, range, pattern, or `oneOf` keywords) and Groq's (every property required, closed objects, optional fields as a `null` union). Anthropic gets `strict: true` and one tool call at most; Groq gets the lowest reasoning effort its SDK offers (`reasoningEffort: "low"`). Haiku 5.5 takes no temperature and skips thinking on a forced call, so neither is set.
- **Validation and one retry, for both adapters.** The input is checked with Zod: structure, then calendar dates, non-negative amounts, and length limits. A failure, a reply with no tool call (AI SDK 7 throws `ToolChoiceViolationError`), or Groq's own `400 tool_use_failed` gets one more call with the problems listed. A second failure is `invalid_output`. A refusal is not retried.
- **Evidence by quotation.** Each quote is found in the turn's utterances: exactly, then ignoring case and whitespace, then ignoring punctuation at the edges of words. With word timings, when every word of the text the span covers lines up with a recognized word, those words give the audio window and the lowest word confidence. When only some line up (the text says "$50k" where the provider heard "fifty thousand"), every recognized word between the nearest lined-up neighbors counts, and the confidence is capped at the utterance's, so a partial match can't raise it. With no word to attribute, the window is interpolated by character position and the confidence is the utterance's. A field whose quote isn't found is dropped and flagged `unsupported`; a proposal left with no fields is dropped.
- **Risk flags and targets.** Simple patterns flag dates, numbers, and negations, the last including a few words before the quote; evidence below 0.7 gets `low_confidence`. `targetEntityId` is an exact, case-insensitive name or alias match among the session's entities, of the kinds the proposal type allows; an ambiguous match is null. A contact with no match is `new_entity`.
- **Turns.** `runTurn` retries 429s, 5xx, and timeouts, honoring `Retry-After`, then backing off exponentially with jitter, at most 3 attempts inside an 8-second deadline. It returns the `proposal.created`, `usage.recorded`, and `turn.completed` payloads to append, the `error` to send, and a fixed failure code to log. Every failure is an `ExtractionError` with a fixed message; the provider's body, headers, and message are never copied.
- **Cost.** Each call is priced from a dated table: uncached input, cache reads, cache writes, and output (reasoning included), with Haiku's long-prompt card above 100k tokens.
- **AI Gateway, optional.** With `AI_GATEWAY_ACCOUNT_ID` and `AI_GATEWAY_ID` set, `baseURL` points at `https://gateway.ai.cloudflare.com/v1/{account}/{gateway}/{groq | anthropic/v1}` and every request sends `cf-aig-collect-log: false`. The key still travels in the provider's own header.
- **Cassettes at the fetch level.** Providers take a `fetch`. A cassette `fetch` answers from interactions keyed by a SHA-256 of the method, the URL path, and the canonical body, and throws on anything else. `@earshot/agent/testing` ships hand-made cassettes for the demo session's seven turns and the failure cases; `scripts/gen-cassettes.ts` builds them by running the real adapters against hand-written provider responses, and a test fails if the committed files drift. Recording live calls needs `EARSHOT_RECORD_CASSETTES=1` plus a key, and refuses any interaction holding part of one.

## Consequences

**Good**

- The same code runs in Node and workerd. A workerd test runs both adapters with the edge Worker's compatibility date and flags; it also passes without `nodejs_compat`.
- A key can't outlive its turn or cross to another user: providers are local to a call.
- Evidence comes from code, not from the model's arithmetic, and a missing quote is visible as a dropped field and a flag.
- CI never calls a provider, and a change to the prompt or the schema shows up as regenerated cassette keys.

**Bad**

- The AI SDK adds about 1.8 MB (310 KB gzipped) to a Worker that imports it. Startup time is measured on the first deploy.
- Groq's invalid output costs a second round trip. Groq does have strict structured output (`response_format`), but not with tools. (Since December 22, 2026 Groq is asked for that instead of the tool: [ADR-0066](0066-strict-answers-from-groq.md).)
- Quote matching is literal: a paraphrased quote loses its field. Phase 4's faithfulness check and normalizers replace this.
- Two pieces are local stand-ins: the price table belongs in `@earshot/voice/prices` (WP4) and the retry policy in WP8's shared `retry` machine. Both are single functions to swap.

## Amendment: Phase 4 (WP8, 2026-11-20)

Spec decision 1 moves the choice of record from the model to a deterministic linker (ADR-0027, ADR-0028). What changed here, and what didn't:

- **No CRM list** (since [ADR-0060](0060-names-stages-and-doubt.md), the seven deal stages are the exception). The prompt names at most the account open in Earshot, on one line, and asks the model to quote names exactly as transcribed, never correcting a spelling, and to leave `target` null when the rep names no record. A model that sees the list snaps a mishearing to a CRM spelling just as the keyterm-biased stream does, so their errors line up. Dropping it saves about 1,600 input tokens a turn.
- **Tool schema v2.** `target` is `{ quote, kind, company: { quote } | null } | null` instead of a name copied from the list; a contact has no `target`; `meeting` is a new type with a date and an `HH:MM` time. Still one forced call of `submit_proposals`, still within Anthropic's strict rules and Groq's.
- **The extractor returns drafts.** `extract()` returns the validated tool input, and `runTurn` runs `understand()` on it (`packages/agent/src/understand.ts`, replacing `attach.ts`): evidence by quotation as before, then the linker, then the normalizers and the faithfulness check. `runTurn` takes the session's link index, open account, and earlier links, and returns `proposal.created` v2 payloads and the updated links. `matchEntity` stays, as linker v0, the evals' reference.
- **Risk flags.** `risk.ts`'s patterns are gone. `negation` comes from the NegEx-style check, `low_confidence` stays as it was, and `date` and `number`, which Phase 3 raised on every date and number, gave way to the normalizers' checks of the value against its words (ADR-0030).
- **Unchanged:** providers built per call from the turn's key, validation with one retry, the retry policy, pricing, AI Gateway, and fetch-level cassettes. The cassettes' keys changed with the prompt and the schema, so `@earshot/agent`'s and `@earshot/evals`' were regenerated offline (`cassettes:gen`); no request reached a provider.
- **Bundle:** the understanding step adds about 222 KiB (48 KiB gzipped) to the edge Worker (ADR-0027, Measurements).

## Amendment: Phase 5 (WP10, 2026-11-20)

The session's recap (ADR-0037) is a second kind of call on these adapters. What it shares, and what's its own:

- **The same adapters.** `@earshot/agent/recap`'s `createRecapper` uses the extractor's (now exported as `ADAPTERS`): the provider built per call from the key it's given, with an explicit `baseURL`, and dropped when the call returns; Anthropic strict with one tool call; Groq at low reasoning; no temperature, and no thinking set on Haiku 5.5's forced call. The same price table, error classes (`ExtractionError`, fixed codes only), Groq `tool_use_failed` and `ToolChoiceViolationError` handling, AI Gateway option, and fetch-level cassettes.
- **Its own tool.** One forced call of `submit_recap`, input `{ sentences: [{ kind, text, quotes }], lens }`, within the same strict rules. Validation and one retry with the problems listed, as for `submit_proposals`; a recap must have a headline. Output caps: 2,048 tokens on Anthropic, 4,096 on Groq (since December 22, 2026, 1,536 at first and 2,048 after a cut-off answer: [ADR-0068](0068-reserve-less-room-for-groq.md); 2,048 from December 21, to fit its free plan: [ADR-0048](0048-device-provider-calls.md)).
- **Evidence by quotation, for sentences.** The quotes are located with the same `locateQuote` and `evidenceFor`, and a sentence with none located is dropped, as a field is. A lens field whose quote isn't found is "not mentioned".
- **Its own key slot.** The recap's key rides on `end`, at `end.recap.key`, the only place besides `turn_end.key` where the socket accepts a key-shaped string. It's used for the recap's call, held in that call's closure, and never stored or logged.
- **Its own policy.** A 15 s deadline after the end (target), two attempts at most, and no failure ever thrown: every outcome is a `recap.created`, `created`, `failed`, or `skipped`, with its reason. No prompt cache: one recap per session can't reuse a 5-minute cache.
- **Cassettes.** `scenarios.ts`'s provider-response builders take a tool name (default `submit_proposals`, so the committed cassettes are unchanged). The recap's own, for all 200 debriefs, are `@earshot/evals`' (`recap:gen`). The live check (`recap:live`, one recap per provider under $0.01) answers Appendix B's question 7: whether Haiku 5.5 makes a forced tool call for the recap at its default effort.
- **Bundle:** the recap adds about 37 KiB (10 KiB gzipped) to the edge Worker (ADR-0037).

## Amendment: no strict mode for cards (2026-12-22)

[Anthropic's limits](https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules) on strict schemas, for Claude 5.5 and earlier, are 16 parameters with a union type and 24 optional ones in a request. `submit_proposals` has 23 fields that may be null, and each is a union. So Claude Haiku 5.5 would most likely have refused every request for cards with a 400. No real request had been made; this came from the docs.

- **`submit_proposals` is sent to Anthropic without `strict`.** The call is still forced. The recap (`submit_recap`) and the memory reader (`submit_answer`) are well within the limits and stay strict.
- **A loose answer goes through what Groq's does** (ADR-0066): a missing or empty field becomes null, an unknown field is dropped, and anything else is asked for once more with the problems listed.
- **A call that was cut off is always asked for again.** Claude sends what it had, and the repair would have read the fields it never reached as not said.
- **A test counts the union types and optional fields** in every request to Claude and fails above the limits (`packages/agent/test/requests.test.ts`).
- **If real runs show Haiku often gets the shape wrong,** the next step is a schema with fewer union types.

## More information

- Phase 3 build spec, WP5; the cassettes live in `packages/agent/cassettes/`.
- Still to check with one live call each (spec Appendix B, question 16): AI Gateway's Anthropic path suffix. The live latency of both models is G1b's job.
