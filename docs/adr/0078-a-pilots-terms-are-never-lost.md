# ADR 0078. Note a pilot's price and length when no card has them

## Status

Accepted (2026-12-23). It does for a pilot's terms what ADR-0063 does for a spoken stage.

## Context

"The pilot covers six sites for sixty days at eight thousand dollars" fits no field of a deal: the price isn't the deal's, and nothing holds a length. In the last live check, Claude Haiku answered a line like it with no card at all in three runs of three. The rep would only notice by missing it.

A line in the prompt might help, but it can't be measured until more live checks are approved, and the last three rewrites of the prompt all scored worse.

## Decision

**When nothing else came of a turn, and a sentence gives a pilot both a price and a length, that sentence becomes a note.** `pilotNote` does it in code, for every model, in `understandTurn`. The note is on the company the sentence names. If it names none or several, the rest of the session decides, as for any note.

**No note is made** for a question, a maybe ("if", "might"), old news ("still", "last year"), a quote yet to be sent, or a price that's denied.

## Consequences

- If the model made any card for the turn, nothing is added, even when the card misses the pilot's terms. Adding a second card risks saying the same thing twice.
- Of the 200 debriefs' turns, one matches, and a note is what it should make.
- Other news a model leaves out is still lost.
