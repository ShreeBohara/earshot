# First local account timeline evaluation

The first implementation scored 7/14. After fixes to date history, deal stages, commitment matching and amount formatting, the local timeline scored **14/14**. It returned the correct answer and required evidence on **10/10 answerable questions**, and abstained without citations on **4/4**. The run used 11 synthetic turns across two accounts. Each cutoff includes evidence recorded at that instant.

| Question                          | First answer and sources                | Final answer and sources                          | Final grade |
| --------------------------------- | --------------------------------------- | ------------------------------------------------- | ----------- |
| kickoff-before-first-debrief      | Abstained                               | Abstained                                         | Pass        |
| kickoff-before-correction         | `2027-02-10` · `glint-target-initial`   | `2027-02-10` · `glint-target-initial`             | Pass        |
| kickoff-at-correction             | `2027-02-10` · `glint-target-initial`   | `2027-02-11` · `glint-target-correction`          | Pass        |
| kickoff-after-reschedule          | `2027-02-10` · `glint-target-initial`   | `2027-02-24` · `glint-target-moved`               | Pass        |
| kickoff-original-after-reschedule | `2027-02-10` · `glint-target-initial`   | `2027-02-11` · `glint-target-correction`          | Pass        |
| kickoff-confusable-account        | `2027-02-12` · `gilt-target`            | `2027-02-12` · `gilt-target`                      | Pass        |
| deal-stage-initial                | `discovery` · `glint-stage-initial`     | `discovery` · `glint-stage-initial`               | Pass        |
| deal-stage-after-transition       | `discovery` · `glint-stage-initial`     | `proposal` · `glint-stage-proposal`               | Pass        |
| deal-stage-confusable-account     | Abstained                               | `procurement` · `gilt-baseline`                   | Pass        |
| export-send-date-unrecorded       | Abstained                               | Abstained                                         | Pass        |
| export-relative-to-deadline       | Abstained                               | `after` · `glint-commitment`, `glint-export-sent` | Pass        |
| export-confusable-commitment      | Abstained                               | Abstained                                         | Pass        |
| budget-before-approval            | Abstained                               | Abstained                                         | Pass        |
| budget-after-confirmation         | `12,000 USD` · `glint-budget-confirmed` | `12000 USD` · `glint-budget-confirmed`            | Pass        |

The first run cited an accepted source on four of the ten answerable questions. Three passed outright. The fourth cited the budget confirmation and returned `12,000 USD`, where the question required digits followed by the currency. For the final budget answer, the scorer accepts either the approval or the confirmation. For the export comparison it requires both the January 20 commitment and the January 21 delivery.

## What this measures

The generator receives only the account, cutoff, prompt and transcript fields. The question ID labels the output after generation. Changing the ID or injecting fabricated expected answers is covered by a regression test. The existing scorer grades the candidate separately. We used failure patterns from the first run to improve the implementation, so the final result measures this development seed. The Phase 7 gate still needs an independently authored set of roughly 200 questions.

Eight additional synthetic checks originally matched their expected values. A subsequent audit found a date error in one positive control and one exploratory probe. A March 5 turn claimed a security packet had been sent on May 9. A March 7 turn claimed a checklist went out on May 9. Both questions had March cutoffs. The original positive control rewarded a future delivery, and the original report incorrectly listed the checklist abstention as a miss. These probes are separate from the frozen 14 questions.

| Transcript and cutoff                                                                                        | Initial reader               | Updated reader                              |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------- | ------------------------------------------- |
| “The finance director approved the pilot budget of EUR 8,500.” Asked who approved it after the March 7 turn. | Abstained                    | “The finance director”, citing the approval |
| “We sent the security packet on May 9, 2028.” Recorded and queried in March.                                 | May 9, citing the March turn | Abstained                                   |
| “The compliance checklist went out on May 9, 2028.” Recorded and queried in March.                           | Abstained                    | Abstained                                   |
| Same checklist words recorded May 10 and queried after that turn.                                            | Abstained                    | May 9, citing the May 10 turn               |

The updated reader still abstains when the words express doubt about delivery or date an event other than dispatch. Approver extraction covers an expressly named actor and an identifiable budget. Broader attribution, commitments and multi-turn reasoning remain open.

## Reproduce locally

From the repository root, use a new output directory. The generator refuses to overwrite an existing file.

```sh
result_dir="$(mktemp -d)"
pnpm --filter @earshot/evals timeline:answer --output "$result_dir/answers.json"
pnpm --filter @earshot/evals eval:memory --answers "$result_dir/answers.json"
```

Start the web app with `pnpm --filter @earshot/web dev` and open `/local/timeline` to inspect source quotes or try another transcript file. The route is available in local development. [Frozen questions and transcript evidence](timeline.v1.json) · [Scoring rules](../../../docs/adr/0053-memory-eval-seed.md)
