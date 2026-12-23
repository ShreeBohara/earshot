# ADR 0075. A note that names a company goes on the company

## Status

Accepted (2026-12-23), in a change of its own so it's easy to undo. It settles for notes what ADR-0070 left open: "a company named after an earlier card on its own deal". The linker and its parameters (ADR-0028) are unchanged.

## Context

A company's name also names its deals, since reps often say one for the other. Alone, a note on "Juniper Bay Telecom" links to the company at 0.90. Beside a contact card from the same company it drops to 0.66, against 0.34 for the company's deal, and Earshot asks. The rep said the company's name and nothing about a deal.

## Decision

**When the linker asks between a company and that company's own deals, a note goes on the company** (`companyOfNote`).

**It still asks when:**

- **Another company may be meant.** The name is read again among companies alone, and must link by itself.
- **The turn points to a deal:** the words "deal", "renewal", "pilot" or "opportunity", any word of one of the company's deals ("rollout" for a site rollout), or another card that names a deal. The whole turn counts, not only the note's sentence.

Only notes change. A task, a promise, a meeting or a deal update asks as before.

## Measured

On the 200 debriefs, both providers alike:

| | Before | After |
|---|---|---|
| Turns fully right | 669/726 | 669/726 |
| Wrong accounts | 2/639 | 2/641 |
| Loud cards | 113/751 (15.05%) | 111/751 (14.78%) |

Two notes stop asking, and both link the right company. `d107` turn 4 now matches its label. `d026` turn 2 doesn't: its label expects the question. The labels are unchanged.

The loud share now meets the spec's 15%, so the eval gate goes from its interim 17% (ADR-0035) to 15%.

## Consequences

- A note that is really about the deal, said without any word for it, goes on the company. The rep can move it on the card.
- **To undo it,** revert the change. That puts back the question, and the 17% gate with it.
