# Cross-turn account timeline evaluation

The reader answered **45/160 answerable questions with complete citations**, up from 0/160 on the same frozen corpus. Including 40/40 correct abstentions, the score rose from 40/200 to **85/200**. Of the 45 newly supported answers, 11 cite multiple transcript turns. The Phase 7 target is 95% on each measure.

| Topic                     | Questions | Answerable | Fully supported | Correct abstentions |
| ------------------------- | --------: | ---------: | --------------: | ------------------: |
| Schedules and deal stages |        70 |         56 |               1 |                  14 |
| Budgets and approvals     |        65 |         52 |              20 |                  13 |
| Commitments and delivery  |        65 |         52 |              24 |                  13 |

### Development exposure

The implementers received unlabeled transcripts and prompts for nine of the 21 histories. The previously published baseline also described examples, including the stage return. All 200 questions are part of a public development benchmark. A fresh evaluation is still needed for release.

| Histories supplied as examples | Questions | Answerable | Fully supported | Correct abstentions |
| ------------------------------ | --------: | ---------: | --------------: | ------------------: |
| Nine supplied                  |        88 |         71 |              40 |                  17 |
| Twelve other histories         |       112 |         89 |               5 |                  23 |

## Newly supported answers

Each row passed the frozen scorer for both the short answer and an entire accepted evidence set. Source IDs refer to the [frozen transcripts and questions](independent.v1.json).

### Multiple cited turns

| Question ID                    | Question                                                                                                           | Answer               | Source IDs                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------ | -------------------- | -------------------------------------------------------- |
| `a-quillbarrow-water-q10`      | Which stage applied immediately before the return to Field Review? Use the stage label.                            | On Hold              | `a-quillbarrow-water-s5`, `a-quillbarrow-water-s6`       |
| `b-rivet-cove-difference`      | How much higher was the revised monitoring ceiling than the first approval? State the increase as USD plus digits. | USD 12000            | `b-rivet-cove-approval`, `b-rivet-cove-receipt`          |
| `b-bracken-orbit-two-eu-lines` | List the current signed EU amounts, scanners first and training second, exactly like EUR 1000 / EUR 2000.          | EUR 30000 / EUR 9000 | `b-bracken-orbit-eu-fix`, `b-bracken-orbit-training-yes` |
| `b-mica-lantern-sum`           | What is the combined current approval for migration and translations? Enter USD and digits.                        | USD 40000            | `b-mica-lantern-vendor`, `b-mica-lantern-shift`          |
| `c-q005`                       | Was the diagram emailed before, on, or after the original due date?                                                | after                | `c-s001`, `c-s004`                                       |
| `c-q006`                       | Against the revised date, did Mara send the diagram before, on, or after it?                                       | before               | `c-s003`, `c-s004`                                       |
| `c-q007`                       | How many calendar days elapsed from sending the diagram to its arrival? Give a numeral.                            | 1                    | `c-s004`, `c-s005`                                       |
| `c-q010`                       | Which reached the buyer first: kiln diagram or glaze card?                                                         | glaze card           | `c-s002`, `c-s005`                                       |
| `c-q015`                       | Did the route map go out before, on, or after the promised date?                                                   | on                   | `c-s006`, `c-s008`                                       |
| `c-q018`                       | How many calendar days separated map dispatch and log pickup? Give the numeral.                                    | 3                    | `c-s008`, `c-s010`                                       |
| `c-q025`                       | Were the settings sent before, on, or after the agreed date?                                                       | before               | `c-s011`, `c-s014`                                       |

### One cited turn

| Question ID                                | Question                                                                                                                                        | Answer        | Source IDs                    |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----------------------------- |
| `b-rivet-cove-opening`                     | I’m filling in the original line monitoring request. Give me the amount as USD followed by whole dollars without commas.                        | USD 90000     | `b-rivet-cove-ask`            |
| `b-rivet-cove-first-clearance`             | The quote and the clearance are different. What dollar limit did Finance actually clear for line monitoring by this point? Use USD then digits. | USD 60000     | `b-rivet-cove-approval`       |
| `b-rivet-cove-replacement`                 | Update the sheet with the revised line monitoring ceiling. Write USD followed by the number, no separators.                                     | USD 72000     | `b-rivet-cove-receipt`        |
| `b-rivet-cove-install-quote`               | Which amount was quoted for the separate installation, in USD plus digits?                                                                      | USD 18000     | `b-rivet-cove-split`          |
| `b-rivet-cove-install-final`               | Maintenance got install approval later. Enter the signed amount as USD plus digits, with no comma.                                              | USD 15000     | `b-rivet-cove-install`        |
| `b-bracken-orbit-original`                 | Pull the amount Site Operations originally asked for the EU warehouse scanners. EUR and digits only, please.                                    | EUR 48000     | `b-bracken-orbit-eu-proposal` |
| `b-bracken-orbit-first-signed`             | I need the signed EU warehouse scanner line for an October 10 snapshot. Use EUR and digits.                                                     | EUR 36000     | `b-bracken-orbit-eu-yes`      |
| `b-bracken-orbit-pounds`                   | Isolate the signed UK repair-stock pot for me. Give the figure in GBP followed by digits.                                                       | GBP 26000     | `b-bracken-orbit-uk`          |
| `b-bracken-orbit-training-request`         | The training line went to a meeting. What amount was floated for it, in EUR plus digits?                                                        | EUR 12000     | `b-bracken-orbit-stage2`      |
| `b-opal-gantry-trial-amount`               | In the trial row I need authorized funds. Give the number as CAD followed by digits.                                                            | CAD 6000      | `b-opal-gantry-trial-ok`      |
| `b-opal-gantry-rollout-held`               | What amount is in the held rollout request? Format it as CAD plus digits.                                                                       | CAD 95000     | `b-opal-gantry-rollout`       |
| `b-opal-gantry-running-rollout`            | Snapshot the rollout approval on October 20. I need currency code and whole dollars, e.g. CAD 1000.                                             | CAD 70000     | `b-opal-gantry-rollout-ok`    |
| `b-opal-gantry-rescinded`                  | Does the rollout still have an approved budget after the rescission? Reply Yes or No.                                                           | No            | `b-opal-gantry-freeze`        |
| `b-opal-gantry-spend`                      | What did the completed trial actually cost? Enter CAD and digits.                                                                               | CAD 4800      | `b-opal-gantry-trial-close`   |
| `b-opal-gantry-underspend`                 | How much of the signed trial allocation went unused? Give CAD followed by digits.                                                               | CAD 1200      | `b-opal-gantry-trial-close`   |
| `b-juniper-ballast-quote`                  | What's the vendor's dashboard quote with training included? Enter USD and digits.                                                               | USD 60000     | `b-juniper-ballast-upsell`    |
| `b-juniper-ballast-committed-after-review` | Following the committee's letter, what ceiling should I use for the dashboard, in USD plus digits?                                              | USD 55000     | `b-juniper-ballast-letter`    |
| `c-q001`                                   | Which item did Mara put a date against, the glaze card or the kiln diagram?                                                                     | kiln diagram  | `c-s001`                      |
| `c-q002`                                   | How did the buyer get the glaze card: email or pickup?                                                                                          | pickup        | `c-s002`                      |
| `c-q004`                                   | What is the revised due date for the diagram? Give the month and day.                                                                           | March 10      | `c-s003`                      |
| `c-q008`                                   | What part of the diagram does the buyer want bigger? Give the part name.                                                                        | legend        | `c-s005`                      |
| `c-q011`                                   | What was due on March 8? Use the file name.                                                                                                     | radio log     | `c-s006`                      |
| `c-q013`                                   | Which file lost its deadline: route map or radio log?                                                                                           | radio log     | `c-s007`                      |
| `c-q014`                                   | As of the March 6 dispatch, was the radio log sent or still in the office? Answer sent or in office.                                            | in office     | `c-s008`                      |
| `c-q016`                                   | What was the pickup date for the radio log? Month and day only.                                                                                 | March 9       | `c-s009`                      |
| `c-q017`                                   | What day did the dispatcher collect the log? Month and day only.                                                                                | March 9       | `c-s010`                      |
| `c-q019`                                   | Which file did the dispatcher sign for, route map or radio log?                                                                                 | radio log     | `c-s010`                      |
| `c-q021`                                   | Which had a firm date in Tess's first offer, loom settings or yarn sample?                                                                      | loom settings | `c-s011`                      |
| `c-q022`                                   | Which date did the mill suggest for the yarn sample? Month and day only.                                                                        | March 8       | `c-s012`                      |
| `c-q023`                                   | How did Tess respond to the proposed March 8 pickup date? Choose accepted, declined, or deferred.                                               | deferred      | `c-s012`                      |
| `c-q024`                                   | What had to happen before the mill would pick a sample day? Use the event name.                                                                 | loom trial    | `c-s013`                      |
| `c-q026`                                   | What pickup day did the mill ultimately name? Month and day only.                                                                               | March 16      | `c-s015`                      |
| `c-q028`                                   | Where was the sample at the March 12 check-in? Answer with Tess or at the mill.                                                                 | with Tess     | `c-s015`                      |
| `c-q053`                                   | When did Nell send the slip? Month and day only.                                                                                                | March 7       | `c-s030`                      |

## Remaining gaps

The reader abstained on 115 answerable questions. Every affirmative response passed. All 40 previously correct abstentions still passed. The original 14-question seed also passed in full.

Only one of 56 schedule and stage questions passed. For example, the reader still declined the original walkthrough date and its replacement for Siltmark Cooling. It also declined the department responsible for a Rivet Cove budget revision and the role that approved the Opal Gantry rollout. These cases need better tracking of appointments, amendments and responsibility across turns.

The [full submission](cross-turn.v1.answers.json) includes every abstention. Compare it with the [original submission](independent.v1.baseline.json) and [baseline report](independent.v1.results.md).

## Reproduce

From the repository root, generate a new submission and run the original scorer. The scorer exits with status 1 while either 95% threshold is missed.

```sh
fixture="$PWD/packages/evals/memory/independent.v1.json"
run_dir="$(mktemp -d)"
pnpm --filter @earshot/evals timeline:answer --input "$fixture" --output "$run_dir/answers.json"
pnpm --filter @earshot/evals eval:memory --fixture "$fixture" --answers "$run_dir/answers.json"
```
