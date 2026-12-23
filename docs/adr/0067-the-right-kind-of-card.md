# ADR 0067. Put a card of the wrong kind right where the words settle it

## Status

Accepted (2026-12-22), after the first eight scripts on real providers. It extends ADR-0038 (follow-up questions).

## Context

Speech was fine in that run (3.7% of words misheard), but several cards were wrong. A price and a promise ended up in notes, a debt became two cards, a call someone wanted became a meeting, a job title and a due date were left out, and "Ingrid Dalgaard at Pier Logistics" was offered as an email address. The model had one line about each type, no example, and nothing for the close calls.

## Decision

**The prompt states the close calls** (rules 9 to 13 in `packages/agent/src/prompt.ts`), each with a short example that isn't from the scripts, and the types' descriptions match.

**Code changes a card only when the card's own quoted words settle it** (`packages/agent/src/kinds.ts`), before anything is linked. Reps say several things in one long sentence, so a rule never reads past the quote, and a quote that joins two things, depends on something, or denies it settles nothing.

| The card's quote | What happens |
|---|---|
| "I told Lena we'd extend the trial", in a note that says that | It becomes a commitment to Lena |
| One thing, as two kinds of card, where one quotes all the words the other does | One stays: the commitment for a promise, the task for "I owe" or a call someone wants, the meeting for one that's agreed. If the quote doesn't say which, both stay. So do two cards with different days, or a meeting with a time |
| An email that isn't an address | It's never offered. The card says so, and asks "What's the email address?" |

The email question is the one follow-up a loud card gets, since it's what the card is loud about (`contact_email`, a new `FollowupRule`).

## Only in the prompt

- **An amount or a close date in a note, a due date or a job title left out.** The first version of this change settled these in code from the whole sentence, and turned right cards wrong: "Follow up with Dana on the pricing she saw Tuesday" became due on Tuesday, and "They signed with a competitor for $40,000" asked to set the deal's amount. Telling those apart takes the meaning of the sentence. A missing date is safe, because Earshot already asks when a thing is due.
- **A call someone wants is a task to set it up.** Code settles it only when the model made both cards. The 200 debriefs disagree with themselves here: "wants a security review call on Tuesday" is a task in the hand-written ones, and "wants a site visit tomorrow" is a meeting in the generated ones. A code rule would break the second kind, so the scripts and the code stay as they are. The nine generated turns are `d049` turn 1, `d055` turn 1, `d093` turn 4, `d134` turn 3, `d140` turn 1, `d163` turn 2, `d168` turn 2, `d169` turn 1 and `d174` turn 4. Only `d049` is in the live smoke set, and that report says a task there isn't a model mistake.
- **A note goes to the company unless it's only about the person.** The words don't settle what a note is about.

## Measured

- The 200 debriefs score the same as before. That says little here: only 2 of their 893 sentences carry two cards. The sentences that say two things are in `packages/agent/test/kinds.test.ts`, each tried with the model's cards quoting their own words and the whole sentence.
- Of the debriefs' 80 commitments, put in a note that quotes the whole turn, 11 come back; with the short quotes the prompt asks for, none does. None of their 190 notes changes. So this is a small net, and most of the work is the prompt's.

## Why not

- **Read the whole sentence.** It catches more, and changes cards that were right, without a flag.
- **A second model call to check the kinds.** It costs a request a turn, and requests are what the free plan runs out of.

## Consequences

- Whether the model follows the new rules needs another live run. The prompt is about 300 tokens longer.
- Every recorded extraction request changed, so the cassettes were regenerated offline from the same answers. `pilot.v1` was not regenerated, and its test still rebuilds every log.
