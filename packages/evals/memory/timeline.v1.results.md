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

Eight additional synthetic checks exercised a different account pair, dates and currency, including cancellation, a cutoff, a delivery and a commitment date. All eight produced their expected answers and source IDs. Two further probes exposed limitations:

| Available transcript                                           | Question                                | Observed response      | Supported answer     |
| -------------------------------------------------------------- | --------------------------------------- | ---------------------- | -------------------- |
| “The finance director approved the pilot budget of EUR 8,500.” | Who approved the pilot budget?          | Abstained, no citation | The finance director |
| “The compliance checklist went out on May 9, 2028.”            | When was the compliance checklist sent? | Abstained, no citation | May 9, 2028          |

Independent PR review added examples with multiple budgets and kickoffs on one account, dates expressed as bounds, and a withdrawn deadline. Regression tests cover those cases alongside the original seed. [Timeline regression tests](../../understanding/test/timeline.test.ts)

The reader recognizes a small set of events. It can miss an explicitly stated actor or an unfamiliar expression for delivery. Cover these cases with fresh wording and unseen accounts before extending the extraction rules.

## Reproduce locally

From the repository root, use a new output directory. The generator refuses to overwrite an existing file.

```sh
result_dir="$(mktemp -d)"
pnpm --filter @earshot/evals timeline:answer --output "$result_dir/answers.json"
pnpm --filter @earshot/evals eval:memory --answers "$result_dir/answers.json"
```

Start the web app with `pnpm --filter @earshot/web dev` and open `/local/timeline` to inspect source quotes or try another transcript file. The route is available in local development. [Frozen questions and transcript evidence](timeline.v1.json) · [Scoring rules](../../../docs/adr/0053-memory-eval-seed.md)
