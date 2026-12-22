# ADR 0064. Hide a question another card answers, and don't rank records from two readings

## Status

Accepted (2026-12-22), after the third debrief on real providers. Amended the same day: a possessive only one witness wrote is no conflict (below). It adds to ADR-0038 (follow-up questions), ADR-0035 (the inbox) and ADR-0029 (the second witness).

## Context

All three cards of the third debrief were right. Two questions on them were not:

1. "Mark it closed won" asked "What's the amount?". The next sentence gave the amount, a second card for the same deal carried it, and the question stayed. SessionDO asks about each turn's cards alone, so it also asks when the amount comes first.
2. The live transcript heard "Allen Foster", a contact of the open account. The second witness heard "Alvin Foster", which nobody in the CRM is called. The card asked, offering Allen Foster at 93% beside "A new record" at 98%.

## Decision

**A question another card answers isn't shown** (`openFollowups` in `apps/web/lib/inbox/followups.ts`). "What's the amount?" goes when another deal update of the same debrief, for the same CRM deal, carries an amount and is waiting or accepted. The order doesn't matter.

- It is worked out from the cards each time they're shown, on the debrief page and in the Inbox. The log keeps the question as asked, so there is no new event, and debriefs already recorded are right too.
- **If the card that answered is rejected, the question comes back,** since the amount is missing again. Undoing the rejection hides it. The same goes for a card accepted with its amount cleared.
- A card that still asks which deal it is about answers nothing until a deal is chosen.
- Only the amount works this way, because it belongs to the deal. A due date belongs to one task, and another task's date doesn't answer it.
- A question whose answer box is open stays until the box closes. One that leaves while it has focus hands focus to its card.

**No percentages where the two witnesses named different records** (`comparableOdds` in `apps/web/lib/capture/copy.ts`). Each number came from its own reading, so side by side they rank nothing. The first-person line already quotes both names. A question from one reading keeps its odds. The pilot page shows the same: it kept them at first, but nobody had taken the pilot yet, and it should test the cards the product has.

**A possessive only one witness wrote is no conflict** (amendment; `onlyPossessive` in `packages/understanding/src/witness/compare.ts`). The live run found it: the witness heard "Priya Nair's" where the card quotes "Priya Nair", and Earshot asked who that was. When the readings conflict and exactly one of them ends in "'s" (straight or curly apostrophe), it is taken off and the two are compared again. If they agree then, nothing is asked. Measured on the same two sets, the same on both providers:

| | Before | After |
|---|---|---|
| Right links asked about, debriefs | 19 | 15 |
| Right links asked about, confusable names | 12 | 12 |
| Wrong links caught, debriefs | 47 | 47 |
| Wrong links caught, confusable names | 28 | 28 |
| Wrong accounts, debriefs | 2 of 635 | 2 of 639 |

- The confusable names contain no apostrophe, so they can't show a gain. With an "'s" added to the second reading of all 600, the rule gives the same 12 and 28; without the rule, 314 right links would be asked about.
- The readings are compared as heard first, so a record whose own name has the "'s" ("Macy's") is found as before. Two readings that each link their own record ("Macy's" and "Macy") still ask.
- Names that end in s (James, Harris, Banks) and plurals ("the Nairs") have no apostrophe before the s and are left alone.
- Only the comparison changes, not how the live words are linked.

**Nothing else in the second witness's rule changes.** The narrow exception was: don't ask when the live transcript's pick is a contact of the open account, the surname agrees, and the other name matches no record. It was measured first, on the 200 debriefs and on all 600 confusable names:

| | Right links asked about | Wrong links caught |
|---|---|---|
| Today, debriefs | 19 | 47 |
| Today, confusable names | 12 | 28 |
| Let through by the exception, surname sounds the same | 5 | 2 |
| Let through by the exception, surname spelled the same | 4 | 1 |

What it lets through is "Ravi Patel", someone new, whom the live transcript snapped to the CRM's "Raj Patel". That is the same shape as Allen and Alvin: both transcripts agree on the surname, and only the first name says it's another person. Asking is acceptable and a wrong link isn't.

## Why not

- **Close the question in the log.** It needs a new reason in the event contract and a way to reopen it when the answering card is rejected, and old debriefs would stay wrong.
- **Don't ask when an earlier card has the amount.** The question would then be missing if that card is rejected.
- **Also require the first names to sound alike.** At 0.6 or more, 3 right links and no wrong one get through. But the line would be drawn after seeing the one pair it has to exclude (Raj and Ravi, 0.5), and Allen and Alvin score 0.75, as Thomas and Tamsin do.

## Consequences

- A name like Allen Foster's is still asked about when the second witness mishears it.
- Loud cards on the 200 debriefs go from 117 to 113 of 751 (15.05%, one card over the 15% budget), so CI's interim ceiling goes from 18% to 17% by its own rule (ADR-0035).
- **The pilot's set stays as committed,** and it is older than the possessive rule: two of its cards, both in `s09` ("Kathrin Moore's" and "Zoe Perk's"), ask a question the product no longer asks. Its builder compares the readings as heard, so it still rebuilds the set byte for byte.
- The numbers come from scripted mishearings, not real audio.
