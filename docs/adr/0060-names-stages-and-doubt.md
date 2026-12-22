# ADR 0060. Read a card's record, stage and doubt from the words that carry them

## Status

Accepted (2026-12-21), after the first debrief on real providers. It changes parts of ADR-0025 (what the prompt holds) and ADR-0030 (`verbatim` and `low_confidence`). 0059 is taken by a branch that isn't merged yet.

## Context

The first real debrief (Deepgram Nova-3, Groq `openai/gpt-oss-20b`) gave three cards, and none was ready to accept:

1. "I promised Alan Foster an onboarding plan" had the right promise and date, and no record. The model left `target` empty with "Alan Foster" in the commitment's `counterpart`.
2. "So mark it closed won" was heard as "market closed to win" by both speech engines, and came back as a note.
3. Every card said "Low confidence", each for one word beside the value. On the amount, "81,500" scored 1.00 and "coastal" 0.65.

The second turn also took two model answers, and nothing recorded why.

## Decision

**An empty target is filled from the words** (`packages/agent/src/understand.ts`), in this order:

1. **The name the card carries:** a commitment's counterpart, a meeting's attendees. The linker reads it like any named target. With no account open "Alan Foster" asks between Alan, Allan and Allen Foster; with Coastal Power Systems open it links that account's Allen Foster. It wins over the open account.
2. **A record named elsewhere in the turn, when exactly one fits.** Only names the CRM holds word for word count, and a one-word name must be capitalized. The link is always marked `link_uncertain`, because the rep didn't say the card was about it. When several fit, the card asks, and so it does when a company and a person share the name. A name the CRM only holds sound-alikes of doesn't outweigh the open account. When the name belongs to another account than the open one, the card asks between the two.
3. **The open account**, as before.

**The deal stages are known** (`packages/understanding/src/stages.ts`): seven labels, HubSpot's defaults, which the demo CRM uses.

- The speech engine gets them as keyterms, before every name.
- The model gets them in the tool's schema, with the instruction to quote what was transcribed.
- A listed stage its quote doesn't say is a question: `ambiguous_value`, with the model's stage and the nearest other one as readings. It's loud, so "accept all" and policies skip it.

**Doubt is judged by the words that carry the value** (`carryingSpans`): the expression for an amount or a date, the words that say a name or a stage, and for free text the content words the value uses, or all of them when the value says something the quote doesn't. When no words can be singled out, the whole quote counts. The evidence still plays the whole quote.

**`turn.completed` may carry `rejections`:** for each rejected model answer, which call it was, whether the provider or Earshot refused it, the field and the rule. The rules are an enum, and a field must match the tool schema's own names, so no word the rep said or the model wrote can be stored. The field is optional, so events written before it still parse, and the schema version stays 1.

## What the stages push out of the keyterms

Deepgram takes 50 terms and 500 tokens. The demo CRM's 60 companies already overflowed that. The stages cost 7 terms and about 67 tokens, so the last 7 terms drop out:

| Open account | Companies in the list before | After |
|---|---|---|
| None | 50 of 60 | 43 of 60 |
| Coastal Power Systems | 45 of 60 | 38 of 60 |

The terms lost are the lowest-ranked company names, never the open account or its contacts and deals. That is the right trade because a debrief is likelier to state a stage than to name any one of the last seven companies, and because a missed company name still has two chances afterwards (the linker matches by sound, and the second witness), while a stage misheard as "market closed to win" had none. AssemblyAI's list of 100 loses 7 aliases.

## Why not

- **Correct the stage from the sound, without asking.** The words said "market closed to win". A card that turned that into Closed won and looked ready would be right this time and wrong on some other day, on the field where a mistake costs most.
- **Send the model the CRM's names too.** ADR-0025's reason stands: it snaps misheard names to the list, as the biased transcript does, and the errors line up. The stages are few, fixed and the same for everyone, and the check above catches a snap.
- **Read each CRM's own stages.** A connected CRM's stages are in its cached schema. Sending them needs a path to the browser and a limit on their number, and no connected CRM has been used for a debrief yet. Until then the model writes such a stage in the rep's words, as before.

## Consequences

- The tool schema changed, so every recorded extraction request is out of date. The cassettes were regenerated offline from the same hand-written answers. They show that the code handles those answers, not that a model still gives them.
- `pilot.v1` was not regenerated. Its test still rebuilds every log byte for byte, and now allows the manifest's cassette hash, and the set hash over it, to differ.
- The understanding eval can't judge this change. None of its turns with an empty target names a record, and its utterances have no word timings. The three real turns are tests instead (`packages/agent/test/first-debrief.test.ts`).
