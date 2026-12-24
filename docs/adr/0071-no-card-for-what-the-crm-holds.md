# ADR 0071. Make no contact card for what the CRM already holds

## Status

Accepted (2026-12-22), amended three times on 2026-12-23: a described job isn't a job title, a company may be quoted loosely, and a name may be quoted with more around it (all below). It runs before ADR-0060's and ADR-0070's reading of a turn's targets, and changes neither. It adds a field to `POST /api/sessions` (ADR-0023).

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
- a value the quoted words don't say ("the new head of finance", written as "COO")
- any other warning on the card, except a title, email or phone that was only heard faintly, or a company quoted loosely (second amendment)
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
- The pilot's committed set was built before this rule, so its builder leaves the rule off (`keepsKnownContacts`) and the set rebuilds unchanged.
- Five debriefs change something about a person that the demo CRM already held. The demo CRM now holds an older title or email for those five (`OUT_OF_DATE` in its seed), so the 200 debriefs score as before: 669 of 726 turns, 2 wrong accounts.

## Amendment: a described job isn't a job title (2026-12-23)

"Geoffrey Walsh, who runs their supply chain" made a card with the title "runs supply chain". Accepted, it would have replaced "Supply Chain Lead", and it turned the note beside it into a question.

**The title is left off a contact card when all of these hold.** If nothing else on the card is new, the card isn't made.

- **The words quoted for the title describe the job.** They start with runs, handles, manages, leads, heads, oversees, looks after, takes care of, in charge of, or responsible for. How the model wrote the title doesn't matter.
- **The card is surely about a person the CRM holds with a title.** A new person, an uncertain link, another company or an empty title keeps the card.
- **Nothing in the turn says it's news:** "now", "not", "took over", "moved", "promoted", "new", "update" and the like, anywhere in the turn.

Both word lists are short because each fails safely. A verb that isn't listed keeps its card, as before. The words for change are looked for in the whole turn, not only the sentence, because missing one would lose a real change.

**What it gives up:** a change said with none of those words. "Erik Nilsson runs procurement", when the CRM says Supply Chain Lead, makes no card. The browser can't compare the two, since it holds fingerprints and not the title.

**Measured:** the 200 debriefs score as before, and none of their titles starts with a verb.

## Amendment: a company may be quoted loosely (2026-12-23)

In one round of a live check, a card that only repeated the CRM got through. Its name, title and company were all what the CRM holds. The one check that could have kept it was the company's: the words the model quoted for a company had to be its name exactly. "Blue Harbor in Denver, spelled B L U E" isn't, and neither is "Their". The run's log doesn't record the quote, so which words it was isn't known.

**A company quoted loosely no longer keeps a card when all of these hold:**

- **The card's company is the one the CRM has the person at.** This was already required.
- **The quote says that company:** its short name, its name with more words around it, or "their", "they" or "them" with no other name beside it.
- **The turn names that company, and no other company the session holds.**
- **Nothing says the person is somewhere else:** no other name after "at", "to", "for", "with", "from", "by" or "joins", even one the CRM doesn't hold.
- **Nothing in the turn says it's news:** the words for change above, or "left", "former", "joins", "hired" and the like.

Otherwise the card stays, since a quote that doesn't fit may name a new employer. The title, email and phone are compared as before, so a card with anything new on it always stays.

## Amendment: a name quoted with more around it, and a title said the other way round (2026-12-23)

In the check on the held-back scripts, Claude Haiku quoted a person's name together with what they do ("Erin Vale runs the floor"). The linker compared all of it with the CRM's names, found none like it, and the card offered a **new** contact for a person the CRM holds. Accepting it would have made a duplicate.

**A contact's name and company are linked by their own words.** `withNamesAlone` finds the card's value inside the words quoted for it and keeps only those. It runs in the browser before this ADR's check, and on the edge before linking.

- **The quote stays whole when the value may be part of a longer name:** "Erin Vale Brandt", "Rose Erin Vale". "Their CFO Erin Vale" is fine.
- **A company's quote also stays whole when the person may have moved:** "from Blue Harbor to Quillmark", "left Blue Harbor".
- **A narrowed company still has to pass the second amendment's checks** before a card is dropped.
- If two people share the name and no company is quoted, the card asks which one, and offers no new one.

**"Director of Procurement" equals "procurement director".** The same goes for a head, lead or vice president of something, with or without "senior". Other titles keep their order, because it can change the meaning: a manager of products isn't a product manager, and the "assistant to the director" isn't one.
