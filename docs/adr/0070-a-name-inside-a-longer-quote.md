# ADR 0070. Find the record's name inside a longer quote, and read a company as a company

## Status

Accepted (2026-12-22). It extends ADR-0060's "a record named elsewhere in the turn" to a target the model did quote. The linker and its parameters (ADR-0028) are unchanged.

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
- **Not changed: a company named after an earlier card on its own deal.** The two share the odds and Earshot asks, as ADR-0027 records for `d009` and `d026`. Leaving deals out when a note names the company fixes four of the 200 debriefs, but `d026` expects the question in two places, so that waits for a decision on its labels.
