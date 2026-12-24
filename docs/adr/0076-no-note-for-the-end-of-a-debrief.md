# ADR 0076. Make no note for words that only end the debrief

## Status

Accepted (2026-12-23), amended the same day: nor for words that only set another company apart (below). It adds to ADR-0062 ("All done?") and runs beside ADR-0071 (no contact card for what the CRM holds).

## Context

"That's all from Blue Harbor" says nothing to record, but some models make a note of it: in one live check of Groq's free default model, three of the five wrong cards were this. Two of them also asked which record they belonged to. Claude Haiku made none on the same lines, so a prompt that works for one model doesn't settle it for all.

Hands-free already knew the phrases that end a debrief ("That's everything"), but not with a customer's name after them.

## Decision

**A note is dropped when its words only end the debrief, end one company's part of it, or move on to the next.** `withoutClosingNotes` does it in code, for every model, in the browser before the answer goes to the edge.

**What counts,** clause by clause, give or take an "okay", a "today" or a "thanks":

- the phrases ADR-0062 lists: "that's everything", "that's it", "I'm done"
- "that's all", "that's it" or "that's everything", then from, for, on or about, then a company
- "that wraps up", then a company
- "let's move on", or "moving on to", "on to", "next up is" or "next is", then a company

**A company is a name or alias the session holds as one, or its first words, at least two** ("Quiet Stone" for "Quiet Stone Dental"). It has a capital, and nothing after it. So "That's all they'll pay this year", "That's it for the pilot" and "That wraps up their budget" keep their notes.

**In doubt, the note stays.** All of these must hold:

- Every clause of the sentences the note quotes is on the list. The whole sentences are read, so "That's it" cut from "That's it for the pilot, they're out" keeps its note.
- The note's own text says nothing else either, unless the whole turn is on the list.
- It isn't a question.

"Moving on from Blue Harbor" and "We're done with Blue Harbor" aren't listed: both may mean giving the customer up.

**One list serves both** (`@earshot/understanding/closing`). Hands-free now also asks "All done?" after "That's all from Blue Harbor". It doesn't after "Moving on to Tidewater", which starts something.

## Consequences

- A rep who sums up one customer and goes on to the next sees "All done?" in between. Talking takes it away, as before.
- Listening still pauses only after 60 s of quiet there. The 10 s are for the whole debrief ("That's everything"): a rep between two customers may think for longer than that, and the next one's first words would be lost.
- "That's it for Blue Harbor", said alone to mean the customer is lost, makes no note.
- A customer the CRM doesn't hold, or whose name was misheard, keeps the note.
- A session started before ADR-0071's `held` field existed keeps every card, these included.
- The pilot's committed set was built before this rule, so its builder leaves the rule off, as for ADR-0071.

## Amendment: nor for words that only set another company apart (2026-12-23)

"Quill Dental in Denver is a different company, and they're not part of this pilot" has nothing to record. Both models made a note of a line like it, on the customer whose name sounds the same.

**A note is also dropped when its words only say that a company isn't the one meant.** `onlySetsApart` (`@earshot/understanding/set-apart`) reads every clause, as above. One of them must name the company set apart:

- "Quill Dental is a different company", or separate account, customer and so on
- "not to be confused with Quill Dental"
- "Not Quill Dental", then "they're a separate account"
- "Quill Dental isn't part of this" or "isn't involved", but only beside "nothing for them": alone, it may be the news

The other clauses may only add "no changes there", "don't touch that one" and the like. "Quill Dental is a separate company now" keeps its note, and so does "a different company, and they want a quote".

Of the 200 debriefs' turns, the rule matches 22, and none of those should make a card.
