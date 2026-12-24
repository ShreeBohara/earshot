# ADR 0063. Never drop a stage the rep said, and link the open account's own deal

## Status

Accepted (2026-12-21), after the second debrief on real providers. It adds to ADR-0060 (deal stages) and ADR-0028 (the linker).

## Context

The same script was read again with Coastal Power Systems open. Two things went wrong:

1. "Counter signed the site rollout this morning. So market closed won." became a note that repeated those words. The stage was heard, and no card carried it.
2. "The final amount on the Coastal rollout was 81,500" asked "Is this about Coastal Power Systems - Site rollout?", though that account was open and has one deal. The linker gave that deal 0.68 and the next one 0.003, and it links from 0.72.

## Decision

**The model is told first.** A rule in the prompt says a stage said as done or to be set is a deal update, even beside a misheard word, and that a note mustn't repeat another proposal. The note's description no longer mentions "how a deal stands".

**Then the code checks** (`spokenStages` in `packages/understanding/src/stages.ts`, `withSpokenStage` in `packages/agent/src/understand.ts`). When a turn says one of the seven stages word for word and no deal update carries the last one said, a card asks "Move Coastal Power Systems - Site rollout to Closed won?".

- It is always a question: `ambiguous_value` on `stage`, which is loud, so "accept all" and policies skip it.
- It is a card of its own, also beside a deal update with an amount, so turning the stage down doesn't lose the amount.
- A stage doesn't count when it's negated ("isn't closed won yet"), waits on something ("once it's closed won", "closed won if they agree"), or is where the deal stays or was ("keep it at contract sent", "from contract sent"). Anything less clear is asked.
- Only the last stage said has to be carried, since an earlier one is often history or taken back ("contract sent, no, closed won"). When several aren't carried, the card offers up to three, the last one first.
- The question is about the record named in the words that say the stage. When they name none, the rest of the turn decides, as for any card without a record. Another deal's update never lends its own.
- A turn whose model call failed asks nothing: the turn is already reported as failed.

**A note that only repeats the stage goes.** It must name the stage and use no content word beyond that sentence and, when it opens with "so", the one before. The question quotes those words.

**The open account's own deal links** (`namesOpenDeal` in `packages/understanding/src/link/link.ts`). A question about a deal becomes a link when all of these hold: the likeliest deal belongs to the open account and has at least 0.5; it leads the next by the usual margin (0.4); and every word said is in that deal's full name, in order, and in no other deal's. The card says "matched in context", so "accept all" still leaves it for a look. The fitted parameters don't change.

## Measured

All offline, on the same made-in-advance answers.

| | Before | After |
|---|---|---|
| Wrong accounts, end to end | 2 of 633 links | 2 of 635 |
| Questions about which record | 32 | 30 |
| Loud cards | 119 of 751 | 117 of 751 |
| Target accuracy | 689 of 751 | 690 of 751 |
| Wrong accounts, confusable names (test split) | 2 of 313 | 2 of 313 |

Both new links are to the right deal. One of them, "Blue Harbor site rollout" in d008, was written down as a question, because that is what linker v1 did with it (ADR-0027), not because the rep's words were unclear. The script now expects the link. With the old expectation, target accuracy stays at 689.

Shortened names of every demo deal, with each account open in turn: the rule linked 23 of 201 with the right account open, all right, and none of 7,839 with another account open.

The stage check changed nothing in the 200 debriefs: their made-in-advance answers already carry every stage.

## Why not

- **Lower the linking threshold.** It would apply to companies and people too, where sound-alikes are the danger the threshold is for.
- **Set the stage without asking.** A stage in a sentence isn't always news about this deal, and it's the field where a mistake costs most.
- **Add "mark it closed won" to the speech keyterms.** Deepgram accepts phrases, so it might stop "market". But its list is full, so a phrase would push out a company name, only a paid call could show that it works, and the stage itself is now heard and kept.

## Consequences

- Some questions will be unneeded: "I got the contract sent over" asks about Contract sent.
- Only the seven listed stages are looked for, word for word. "Closed one" isn't "closed won".
- The prompt and the tool schema changed, so the cassettes were regenerated offline from the same answers. They don't show that a model follows the new rule; only a real debrief can. `pilot.v1` was not regenerated. Its test still rebuilds every log byte for byte, and now also allows the manifest's hash of the 200 scripts to differ, since d008 changed and the pilot doesn't use it.
- The sentences are tests in `packages/agent/test/second-debrief.test.ts`.
