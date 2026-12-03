# Independent account timeline evaluation

Earshot at `f5d38c6` scored **40/200 overall and 0/160 on answerable questions**. All 40 correct responses were abstentions. The engine declined 159 answerable questions. Its one affirmative answer gave the correct stage and cited only one of the two turns required. The same reader scored 14/14 on the development seed. The 95% Phase 7 target remains open.

| Topic                                   | Questions | Answerable | Supported answers | Correct abstentions |
| --------------------------------------- | --------: | ---------: | ----------------: | ------------------: |
| Schedules, stage changes and amendments |        70 |         56 |                 0 |                  14 |
| Budgets, sponsors and approvals         |        65 |         52 |                 0 |                  13 |
| Commitments and delivery                |        65 |         52 |                 0 |                  13 |

## What the reader missed

- Quillbarrow Water's January 27 turn places the deal **On Hold**. The January 31 turn moves it back into Field Review. Asked for the stage _immediately before that return_, the reader answered “On Hold” and cited the January 27 turn alone. The second turn establishes the return the question refers to. See `a-quillbarrow-water-q10`.
- The Research Director approved phase one of Tamarind Flume’s upgrade, then signed a top-up. A subsequent turn confirmed the total. The reader abstained on the total even though either the confirmation or the two approvals could establish it. See `b-tamarind-flume-rollup` in the sources.
- The commitments set asks about the deliverable itself, who received it and comparisons between promises and actual events. The reader declined every answerable question in that set.

[All questions, reference answers, source text and accepted citations](independent.v1.json) · [Every submitted answer and citation](independent.v1.baseline.json)

## Can local search find the evidence?

For each of the 160 answerable questions, we checked whether the retrieved turns contained **all** sources in at least one accepted evidence set. Search used only the selected account’s transcript available by the question’s cutoff. Expected answers and source sets were used for scoring only.

| Method                                 | Complete evidence sets found |
| -------------------------------------- | ---------------------------: |
| First lexical match using BM25         |               95/160 (59.4%) |
| First three lexical matches using BM25 |              146/160 (91.3%) |
| Three most recent eligible turns       |              148/160 (92.5%) |

These 21 synthetic histories have only five or six turns each. Recency is a strong baseline here. The retrieval result measures access to supporting quotes. Producing the requested fact, relating it to earlier facts and citing enough evidence are separate tasks. Longer histories with plausible distractions are needed before choosing a production search strategy.

## Reproduce

Run from the repository root. The final command exits with status 1 when either 95% threshold is missed. Each output path must be new.

```sh
fixture="$PWD/packages/evals/memory/independent.v1.json"
result_dir="$(mktemp -d)"
pnpm --filter @earshot/evals timeline:answer --input "$fixture" --output "$result_dir/answers.json"
pnpm --filter @earshot/evals exec node --import tsx scripts/eval-memory-retrieval.ts --fixture "$fixture"
pnpm --filter @earshot/evals eval:memory --fixture "$fixture" --answers "$result_dir/answers.json"
```

Three authors wrote the 200 questions over 119 turns without consulting the engine. We reviewed the reference answers and fixed wording before the first run. The scorer requires the requested short answer and sufficient citations, and accepts alternative evidence sets where supplied. The corpus SHA-256 is `0991c91b02f263ab35c98a574e663a2108b0b4cddf04be0e07c60476713cbae8`. [Evaluation decision](../../../docs/adr/0055-independent-timeline-evaluation.md)
