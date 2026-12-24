# ADR 0077. Never set a deal's amount to one part of its price, or its stage to one nobody said

## Status

Accepted (2026-12-23). It adds to ADR-0060 (a stage its quote doesn't say is a question) and ADR-0067 (cards put right by their own words).

## Context

In the last live check, Claude Haiku heard that a customer's first phase costs a sum and the rest comes next year. It set the whole deal to that sum in three runs of three, with nothing on the card to show doubt. A wrong price is the worst mistake Earshot can make.

Groq's model heard that a renewal "is a go" and proposed Closed won. The card did ask, but only "Closed won or Closed lost?", and neither had been said.

## Decision

`settleDeals` checks each deal update against its own words, in code, for every model, before the drafts are linked.

**A sum that's one part of the price never becomes the deal's amount without a question.** `partOfPrice` reads the words around it:

- **Named as a part: it becomes a note**, in the rep's own sentence. A part is a phase, an installment, a deposit, money up front, a first year, or a rate ("two hundred a seat", "a year for three years"). So is a pilot, unless the deal is itself a pilot or trial.
- **Perhaps a part: the card asks** "Set Blue Harbor to $40,000? It may be only a part of the price." That's when the rest of the money is mentioned, when the price is split elsewhere in the sentence, or when the rep sets the deal to a part ("set the deal to forty thousand for the first phase").
- **Otherwise nothing changes.** "The total is", "for the whole thing", a part that's over ("after the first phase"), and "the rest of the team" don't count.

The deal's other changes stay on their card. If the model already made a note with the sum, no second one is added.

**A stage is left out when none of its quoted words hints at it.** A hint is a word of the stage's name, even misheard ("market closed one"), or a plain word for it ("they signed" for Closed won). With a hint, the card asks, as before. It also still asks when the stage is all the card has, so the news isn't lost.

## Consequences

- None of the 200 debriefs' expected deal updates changes, whether the model quotes the value or the whole turn. So the 30 hand-written scripts get no new question. The offline score is the same.
- A rep who gives a part and means the whole deal has to set the amount by hand, from the note.
- A split said more than one sentence away from the sum isn't seen.
- "They agreed to it on the phone" beside a price no longer asks whether the deal is won.
- The rules run on the edge, so they need nothing new from the browser.
