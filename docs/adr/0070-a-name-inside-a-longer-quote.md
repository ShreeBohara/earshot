# ADR 0070. Find the record's name inside a longer quote, and read a company as a company

## Status

Accepted (2026-12-22), amended the same day: a deal named by its company (below). It extends ADR-0060's "a record named elsewhere in the turn" to a target the model did quote. The linker and its parameters (ADR-0028) are unchanged.

## Context

The prompt asks the model to quote only the words that name a record. In the quick checks on eight new scripts it often quoted more, and sometimes gave the wrong kind.

| Quoted as the record | Was | Why |
|---|---|---|
| "Sigma Tooling in Boston" | a new record | the linker scores the whole quote as if it were the name |
| "Globelex Systems renewal call just wrapped." | a new record | the same |
| a whole sentence that starts "At Atmos," | a new record | the same |
| "Pacific Coast Electric", as a contact | a question: the company, its deal, or a new record | no person has that name |

A new record for a company the CRM already holds is the worst of these: accepted, it's a duplicate.

## Decision

- **A quote that isn't itself a name is read by the names inside it.** Only names the session holds word for word count, and only of the kind the model gave. They go the way of a card with no target (ADR-0060): one record links and is marked `link_uncertain`, two make a question, and another account's record is a question while one is open. When the name is the open account's own, the two agree and nothing is marked.
- **It gives up when another name may be meant:** a capitalized word before the first known name ("Priya, who works with Omar Haddad"), or one right after it ("Acme Marine"). The quote is then read whole, as before.
- **A name the session holds as one kind of record is that kind,** whatever the model called it. A deal is the exception: reps often name one by its company, so a task or a promise keeps it. A note is about the company.
- **Contact cards are left alone.** There, a longer quote may hold a new person beside a known one.

## Measured

- **The 200 debriefs score exactly as before,** on both providers: 669 of 726 turns and 694 of 751 records right, 2 wrong accounts. Their recorded answers quote names cleanly, so they show only that nothing broke. The accounts and pilot sets rebuild unchanged.
- **The two real runs' targets were replayed.** All four above now link the right record, or ask when "Atmos" could also be Atmas.

## Consequences

- A sentence whose first known name follows an unknown capitalized word still becomes a new record, which Earshot asks about.
- **Not changed: a company named after an earlier card on its own deal.** The two share the odds and Earshot asks, as ADR-0027 records for `d009` and `d026`. Leaving deals out when a note names the company fixes four of the 200 debriefs, but `d026` expects the question in two places, so that waits for a decision on its labels. [ADR-0075](0075-a-note-that-names-a-company.md) settles it for a note that says nothing of a deal.

## Amendment: a deal named by its company, with more words around it (2026-12-22)

Claude Haiku's first real runs asked which record was meant in plain sentences, with the account open. The linker scores the whole quote as a name, so words that aren't in the deal's name count against it.

| Quoted as the record | Card | Was | Now |
|---|---|---|---|
| "The Sparrow close date", as a deal | deal update | asks, with Sparrow's only deal at 0.01 | that deal, marked |
| "Sparrow", as a company | deal update | asks, with the same deal at 0.11 | that deal |
| "Verdant pilot", as a deal | note | asks: Verdant Agritech, or two other companies' pilots | Verdant Agritech, marked: it has no deal |

**A deal update is about a deal,** whatever kind the model gave.

**When the linker links nothing to a deal's quote, and the quote holds a company's name word for word** (`dealOfCompany`):

- **The company has one deal:** that one, marked `link_uncertain`.
- **Several:** the one whose own words are also in the quote ("the Acme renewal date"), marked. Otherwise a question between that company's deals.
- **None:** a note, task, promise or meeting goes to the company, marked. A deal update has no record, and the inbox asks the rep to choose one.
- **Another company's deal is never offered for sharing a word** like "pilot".

**What still holds:**

- **A link the linker makes stands,** even to another company's deal. The stream may have misheard the name: "Acmi expansion", when only Acme has an expansion. Overriding those lost 3 of the 726 turns.
- **Companies that sound alike still make a question,** between those companies' records only. Every company in the demo CRM was tried with six deal phrases and three open accounts, and none was offered a deal for a shared word alone.
- **An unknown capitalized word before the name, or a capital right after it,** still means it isn't that record.
- **A company's bare name** on a task, promise or meeting may mean the company or its deal, so the linker still weighs the two.

**This changes two answers ADR-0063 kept as questions.** "Coastal rollup", a misheard word, and "Coastal rollout" with another account open both link Coastal's only deal now, marked.

**Measured:** the 200 debriefs score as before on both providers, 669 of 726 turns and 2 wrong accounts. The sentences above are in `d027` and `d029`, so the `next` scripts now count as tuned on.

**Consequence:** a rep who names a deal the CRM doesn't hold ("the Sparrow pilot", when Sparrow has only an expansion) gets the company's only deal. It's marked, so "accept all" leaves it for a look.
