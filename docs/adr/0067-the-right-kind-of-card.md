# ADR 0067. Put a card of the wrong kind right where the words settle it

## Status

Accepted (2026-12-22), after the first eight scripts on real providers. It extends ADR-0063 (a spoken stage no card carries is asked about) and ADR-0038 (follow-up questions).

## Context

Speech was fine in that run (3.7% of words misheard), but several cards were wrong. A price and a promise ended up in notes, a debt became two cards, a call someone wanted became a meeting, a job title and a due date were left out, and "Ingrid Dalgaard at Pier Logistics" was offered as an email address. The model had one line about each type, no example, and nothing for the close calls.

## Decision

**The prompt states the close calls** (rules 9 to 13 in `packages/agent/src/prompt.ts`), each with a short example that isn't from the scripts, and the types' descriptions match.

**Code checks what the words alone settle** (`packages/agent/src/kinds.ts`), before anything is linked. Each rule reads one sentence, takes only narrow wordings, uses only words the rep said, and does nothing when unsure.

| Said | What happens |
|---|---|
| "I told Lena we'd extend the trial", in a note | It becomes a commitment to Lena |
| One thing from one sentence, as two kinds of card | One stays: the commitment for a promise, the task for "I owe" or a call someone wants, the meeting for one that's agreed. It keeps the date if only the other had it |
| "Their new head buyer is Lena Ortiz", with no title | The title is filled in from those words |
| "Call Lena about the outage tomorrow", with no due date | The date is filled in, when the sentence ends on the only date it names |
| "They signed the renewal at 30,000", in a note | A deal update asks "Set the renewal's amount to $30,000?", as for a stage. The same goes for a close date |
| An email that isn't an address | It's never offered. The card says so, and asks "What's the email address?" |

The first four change a card without marking it: the words are the rep's, and a wrong one costs an edit. An amount or a close date is a question because a mistake there costs more. The email question is the one follow-up a loud card gets, since it's what the card is loud about (`contact_email`, a new `FollowupRule`).

## Only in the prompt

- **A call someone wants is a task to set it up.** Code settles it only when the model made both cards. The 200 debriefs disagree with themselves here: "wants a security review call on Tuesday" is a task in the hand-written ones, and "wants a site visit tomorrow" is a meeting in the generated ones. A code rule would break the second kind, so the scripts and the code stay as they are. The nine generated turns are `d049` turn 1, `d055` turn 1, `d093` turn 4, `d134` turn 3, `d140` turn 1, `d163` turn 2, `d168` turn 2, `d169` turn 1 and `d174` turn 4. Only `d049` is in the live smoke set, and that report says a task there isn't a model mistake.
- **A note goes to the company unless it's only about the person.** The words don't settle what a note is about.

## Measured

- The 200 debriefs score the same as before. Their recorded answers hold no card of the wrong kind, so that shows the rules leave right cards alone, not that they help.
- So the right answers were spoiled on purpose, one field at a time. Of 190 notes, none became a promise. Of 80 promises turned into notes, 32 came back. Of 195 due dates left out, 161 came back and none was wrong. Of 50 job titles, 8 came back and none was wrong. The rest stay as the model left them.

## Why not

- **Looser wordings.** They would catch more, and change cards that were right. "I told Lena we'd need legal" is no promise.
- **A second model call to check the kinds.** It costs a request a turn, and requests are what the free plan runs out of.

## Consequences

- Whether the model follows the new rules needs another live run. The prompt is about 250 tokens longer.
- Every recorded extraction request changed, so the cassettes were regenerated offline from the same answers. `pilot.v1` was not regenerated, and its test still rebuilds every log.
