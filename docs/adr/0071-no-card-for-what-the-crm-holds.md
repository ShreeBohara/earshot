# ADR 0071. Make no contact card for what the CRM already holds

## Status

Accepted (2026-12-22). It runs before ADR-0060's and ADR-0070's reading of a turn's targets, and changes neither. It adds a field to `POST /api/sessions` (ADR-0023).

## Context

"Erin Vale, their facilities manager, says the pilot went well" makes a model draft a contact card: Erin Vale, facilities manager. The CRM already says so. In the quick checks this was 7 of the 7.7 wrong cards a round for Claude Haiku, and 7 a round for Claude Sonnet. No wording of the prompt stopped it.

It costs more than a tap. A contact card adds its own company to what the turn's other cards could be about, so a note beside it can turn into a question.

Nothing that reads the model's answer knew the CRM's titles, emails or phones. `EntityRef` carries names only, by design.

## Decision

**A contact card is dropped when it is surely about a person the CRM holds and every field on it is what the CRM holds.** `withoutKnownContacts` does it in code, for every model, before the turn's other cards are linked. If it was the only card, the turn has nothing to propose.

**What counts as the same:**

- **Title:** capitals, spacing and punctuation don't count. CEO, CFO, COO, CTO and VP equal their full forms.
- **Email:** capitals don't count.
- **Phone:** digits only, less a leading 1 for North America. A number with an extension never matches.
- **Name and company:** the full name, as the CRM has it, and the record's own company.

**In doubt, the card stays:**

- a new person, a question about which person, or a name spelled another way
- only part of a name ("Erin"): a session is sent at most 250 records, so the CRM may hold another Erin
- a field that's new, different, or empty in the CRM
- a value the quoted words don't say ("runs their supply chain", written as "Supply chain lead")
- any other warning on the card, except a title, email or phone that was only heard faintly
- a person an earlier card of the session changes, because this one may put them back

**Names that sound alike** (Katherine and Catherine Moore) are marked uncertain by the linker. The card is dropped only if its title, email or phone is that person's and none of the others'.

**The browser checks, against fingerprints.** The browser already calls the model and sends its answer to the edge, so dropping the card there comes before any linking. `POST /api/sessions` now also answers with `held`: for each contact in the session, a SHA-256 of its title, email and phone, salted with the session's and the contact's ids. The browser hashes the card's value the same way and compares. The model, its prompt and the edge get nothing new, so the recordings stand and the socket contract is unchanged. If the check fails for any reason, every card is sent.

## Options not taken

| Option | Why not |
|---|---|
| Put the values, or their hashes, on `EntityRef` | It changes the contract, and sends more personal data to the edge |
| Let the edge read them from Postgres | The same data at the edge, and local setups have no database there |
| Send the browser the plain values | Every contact's details in one answer, when the accounts page shows only an email's domain |
| Drop the card on the web server when it's saved | Too late: the rep has seen it, and the note beside it has already become a question |

## Consequences

- **A hash hides a value from view, not from an attack.** Phones and titles are easy to guess, so someone holding the answer could work them out by trying many. Only the signed-in rep's own browser gets it, for contacts in their own workspace. It isn't logged or sent on.
- A session started before this field existed has no `held`, and keeps every card.
- A job said in other words ("runs their supply chain") still makes a card, and still affects the note beside it.
- The pilot's committed set was built before this rule, so its builder leaves the rule off (`keepsKnownContacts`) and the set rebuilds unchanged.
- Five debriefs change something about a person that the demo CRM already held. The demo CRM now holds an older title or email for those five (`OUT_OF_DATE` in its seed), so the 200 debriefs score as before: 669 of 726 turns, 2 wrong accounts.
