# Fresh debriefs: don't tune on these

**Don't change a prompt, a rule or a threshold because of what's in these files until the check they're for has run.** If you work on the prompt or on `packages/agent`, don't read them at all.

There are 16, `d201` to `d216`, written on 2026-12-23. In `SCRIPT_SETS` (`../../src/live.ts`) they're two sets of eight, `fresh-a` and `fresh-b`, every other one each, decided before they were written. Each set is for one final check of one change. After that check it's like any other script: once something is changed because of it, add its ids to `TUNED_SCRIPTS`.

- **How they were written:** one writer had the format, two old scripts, the demo CRM's records and a paragraph on what Earshot is for. It saw no prompt, rule, result or list of past mistakes.
- **How they were labelled:** two readers each worked out the expected cards alone, from the text and [the same written rules](LABELS.md). Where they differed, the rules decided, or the sentence was changed if it could honestly be read both ways.
- **Which checks play them:** the quick check only ([docs/live-run.md](../../../../docs/live-run.md)). They have no recorded answers and no audio, so CI's evals and the spoken run leave them out. `test/fresh.test.ts` checks the files themselves.
- **What the labels themselves score** on 2026-12-23, sent through Earshot as if a model had drafted them: `fresh-a` 33 right, 5 asked and 4 wrong of 42, and `fresh-b` 20 right, 5 asked and 2 wrong of 27. The rest is Earshot's own code, which reads the dates, amounts and records after the model. A model that names a record or a date in other words can land a little above or below that, but compare a score with it, not with full marks. `eval:quick --offline --words script --scripts fresh-a` works it out again.
- **The sets differ in size,** because the split came first. Compare shares, not counts.
- **Ids** go on from the generated debriefs', which end at `d200`.
- Every person, company, address and number is made up.
