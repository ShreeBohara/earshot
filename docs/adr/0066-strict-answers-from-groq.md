# ADR 0066. Ask Groq for strict structured output, and keep a refused answer's reason

## Status

Accepted (2026-12-22), after the first eight scripts on real providers. It replaces the forced tool call on Groq in ADR-0025 and ADR-0037. Anthropic's requests are unchanged.

## Context

In that run Groq answered 400 in five of eight scripts. Three turns were refused twice and ended as `invalid_output` with no card, and a fourth ended as `rate_limited`.

- **The refusals.** The run didn't keep the reasons. Two earlier real debriefs did: a missing `amount` and `closeDate` in one, an unknown field on a proposal in the other. Groq checks a tool call's arguments against the schema but doesn't hold the model to it, so a field left out where the schema wants `null` costs the whole answer.
- **The rate limit.** The free plan counts a request's prompt and its whole output allowance (3,072 tokens) against 8,000 tokens a minute. A refused answer and the retry right after it can pass that. The app waited, as it should, and then started the turn afresh: without the reason for the refusal, asking what had just been refused. A turn has six requests, and that loop can use them all in under a minute, well inside `RATE_LIMIT_WAIT`'s 90 seconds. The run fits this (the two scripts with a 429 also had a 400) but doesn't prove it.

ADR-0025 and ADR-0037 passed on Groq's strict structured output because it can't be combined with tools. Earshot only ever forced one tool to get JSON.

## Decision

**Groq gets `response_format: json_schema` with `strict: true`**, for proposals, recaps and memory answers. One module asks for all three (`packages/agent/src/ask.ts`), on both providers.

- **The schema** is the tool's, with each literal as an `enum` of one value and no descriptions. Groq's docs ([structured outputs](https://console.groq.com/docs/structured-outputs), read 2026-12-22) want every property required, closed objects and optional fields as a `null` union, which it already had. They list `enum` and not `const`.
- **The descriptions go in the prompt**, as comments on a short form of the schema, each said once. The docs don't say whether a schema's descriptions reach the model. This way it reads them exactly once either way.
- **The prompt doesn't name a tool.** A model told to call one it doesn't have tries to, and Groq refuses that too.

**If Groq refuses the strict request itself, the same call goes on as the forced tool call.** Any 400 or 422 that carries no model answer counts. It costs one quick request, and the rest of that turn uses the tool. Nobody could try the strict request with a key before this was merged.

**An answer is repaired when that's all it needs:** `null` for a field left out that may be null, and unknown fields dropped. Every check then runs as before. Nothing else changes, and no value is made up. When a dropped field held a value and the field of that name in the same proposal is empty, the value was put in the wrong place, so the model is asked again.

**A turn remembers across a rate limit** why its last answer was refused and whether Groq took the strict request. All six requests can be used.

## Why not

- **Only repair, and keep the tool.** It would fix the two causes seen, not the ones that weren't recorded.
- **Remember a refused strict request for the whole session.** It would save one short request a turn, in a case that should be fixed rather than lived with.
- **Send the descriptions in both places.** The schema is most of a turn's tokens, and the minute's tokens are what runs out.

## Consequences

- A live check should see no 400 from Groq. A turn with one more attempt than its `rejections` explain, and no rate limit, is the sign that Groq refused the strict request.
- Strict decoding guarantees the shape, not the sense. A wrong card type, a weekday for a date or a quote that isn't in the transcript is caught where it was before.
- Every recorded Groq request changed, so its cassettes were regenerated offline from the same answers. Anthropic's are byte for byte the same, so the pilot's set is too.
