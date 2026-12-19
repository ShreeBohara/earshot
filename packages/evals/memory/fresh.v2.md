# fresh.v2: datasheet

## Purpose

`fresh.v2.json` is a fresh account-memory benchmark for Phase 7. It asks what a rep's own debrief
notes say about an account at a given instant, and it was written after, and apart from, the reader
it will measure. None of its accounts, people, products or wording comes from `independent.v1.json`
or `timeline.v1.json`, so a reader tuned on those fixtures meets this text for the first time.

The file uses the scorer's fixture format (`readFixture` in `packages/evals/src/memory/index.ts`).
`fresh.v2.categories.json` maps each question ID to one of five categories.

## How it was written

An AI agent (a Claude model) wrote the whole benchmark in Phase 7 WP2, blind to the reader under
test: it did not open the reader's code, its design records or its results, and it ran no reader.
It wrote one account at a time, the turns first and then the questions, and checked each account
with a script (word counts, timestamps, history span, that every support turn exists, belongs to
the account and is recorded no later than the question) before re-reading it end to end. An
independent review follows. When the review is done, the benchmark is frozen: its SHA-256 replaces
the `TODO(freeze)` constant in `packages/evals/test/memory-fresh.test.ts`.

Every name is invented: accounts, people, competitors and products. They were not checked against
company registers, so a name may match a real business by accident.

## Contents

- 20 accounts, 189 turns, 200 questions, 10 per account.
- Each account has 9 or 10 turns, spread over 49 to 107 days (median 84 days). Thirteen accounts
  have two turns recorded on the same day.
- Turns are first-person spoken debriefs, 60 to 143 words each (lower quartile 70, median 77, upper
  quartile 100, mean 84.8), with contractions, fillers, self-corrections, relative dates and
  informal names.
- Deal shapes: new logos, renewals and expansions; one or two deals per account; single and
  multiple products; one public tender; one buy through a purchasing consortium. Industries range
  from a credit union and a school district to a regional airline, a marina group and a farm
  co-op.
- Money is in USD (8 accounts), EUR, GBP and CAD (4 each), spoken as words.
- Turns are recorded in 2027 between 13:00 and 20:00 UTC. Each question's `asOf` falls between
  08:00 and 21:59 UTC and after every turn of its day, so "today" and "yesterday" name the same
  dates anywhere from UTC-8 to UTC+2.

| Category         | Questions | Needing two or more turns | With more than one support set |
| ---------------- | --------: | ------------------------: | -----------------------------: |
| extraction       |        35 |                         0 |                              0 |
| multi-turn       |        35 |                        35 |                              5 |
| temporal         |        40 |                        36 |                              6 |
| knowledge-update |        50 |                         1 |                              2 |
| abstention       |        40 |                         — |                              — |
| **Total**        |   **200** |                    **72** |                         **13** |

- **extraction**: one turn states the answer.
- **multi-turn**: the answer combines facts from two or more turns, usually by arithmetic or by
  linking a person or item across turns.
- **temporal**: date arithmetic, before or after, weekday and relative-date resolution, and whether
  a promise was kept on time.
- **knowledge-update**: the latest value as of `asOf`, when earlier turns gave another value. Some
  updates are recorded after `asOf` and must be ignored.
- **abstention**: the answer is `null`, with no citations. The 40 abstentions are of six kinds,
  each written so it looks answerable: the event was cancelled with no replacement (8); the fact
  was only said after `asOf` (8); it was only tentative or proposed (7); it was never said, or
  negated (7); it belongs to another account (6); it belongs to another deal or scope at the same
  account (4).

## Distractors

Turns carry the noise a real debrief does: other accounts named in passing, competitor quotes, a
second deal at the same account, corrected and superseded figures (requotes, discounts, splits,
recounts), meetings proposed, booked, moved, cancelled and held, plans against what happened,
conditional and hedged talk, negations, role changes and departures, stages that move backwards,
and asides that answer nothing.

## Answer formats

Each prompt states its format. Answers are compared after trimming, collapsing spaces and
lowercasing, so the format matters. Formats used: a currency code, a space and digits (`USD 48000`);
`YYYY-MM-DD`; a numeral; `Yes` or `No`; a first name; a stage, system or product name as said;
a weekday or month name; a whole-number percent with its sign; payment terms written like
`net 30`; and a choice between two words the prompt gives.

## Scoring

```sh
pnpm --filter @earshot/evals eval:memory \
  --fixture /abs/path/to/packages/evals/memory/fresh.v2.json \
  --answers /abs/path/to/answers.json
```

Without `--answers` the command only validates the fixture. The answers file is a JSON array of
`{ "questionId", "answer", "citations" }`, one row per question, where `answer` is a string or
`null` and `citations` lists source IDs. A known answer scores only if it matches and its
citations include every turn of at least one support set; an abstention scores only if it answers
`null` and cites nothing. Any citation outside the union of a question's support sets fails the
question, as does a turn from another account or one recorded after `asOf`.

## IDs

Source IDs are `v2-<account>-t<n>` and question IDs `v2-<account>-q<n>`. Each turn's session and
utterance IDs are version 4 UUIDs taken from SHA-256 of a fixed seed, the turn's ID and the field's
name, so the same turn always gets the same pair; the test checks that none repeats or appears in
`independent.v1.json` or `timeline.v1.json`. After editing the file, rewrite and check them with:

```sh
pnpm --filter @earshot/evals exec tsx scripts/fresh-ids.ts
pnpm --filter @earshot/evals exec tsx scripts/fresh-ids.ts --check
```

## Limitations

- The text is synthetic. It imitates spoken debriefs but has none of the errors of a real
  transcript: no misheard words, no missing punctuation, no crosstalk.
- One model family wrote every turn, question and reference, so its habits of phrasing and its
  blind spots run through the whole set.
- English only, in a North American and British register, with USD, EUR, GBP and CAD money and
  2027 dates.
- References rest on one author's reading. A few prompts involve judgment, for instance whether a
  rounded figure is the figure or which turn confirms an event, and the review may find support
  sets the author missed.
- Twenty accounts and 200 questions are enough to compare readers on the whole set, but not to
  rank them reliably within one category of 35 to 50 questions.
