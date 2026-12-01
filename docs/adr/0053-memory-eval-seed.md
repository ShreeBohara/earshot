# ADR 0053. Seed the offline account-timeline eval before beta acceptance

## Context and decision

The owner deferred the authorized Attio check until work-email verification. Hosted verification and the beta decision are also pending. Waiting on those gates would delay evaluation work that needs only synthetic data. Build the Phase 7 timeline fixture and its candidate scorer before the remaining beta checks. Product implementation and the full Phase 7 release gates follow beta acceptance. [Release status](../../STATUS.md)

The fixture uses transcript `recordedAt` cutoffs to test what a rep could know by a question’s `asOf` time. A later correction can change a later answer. The database’s existing `validFrom` and `validTo` fields represent when a fact held. This seed tests evidence availability and needs no database migration.

## Fixture and scorer

Run the fixture and scorer locally from the repository root.

1. Read the synthetic transcript evidence and questions in the [timeline fixture](../../packages/evals/memory/timeline.v1.json).
2. Run `pnpm --filter @earshot/evals eval:memory` to validate the fixture.
3. Save a candidate file as a JSON array. Each entry gives the fixture’s `questionId`, a canonical short fact in `answer` or `null`, and a `citations` array of local source IDs. Use `null` and `[]` to abstain. Use IDs from the fixture in place of these illustrative IDs.

   ```json
   [
     { "questionId": "question-1", "answer": "Discovery", "citations": ["source-1"] },
     { "questionId": "question-2", "answer": null, "citations": [] }
   ]
   ```

4. Run `pnpm --filter @earshot/evals eval:memory --answers /absolute/path/to/candidate.json` to score candidate answers and their citations against the fixture.

Both commands use synthetic data and local files. Scoring exits nonzero if fewer than 95% of all questions pass or fewer than 95% of the answerable questions have the correct answer and sufficient citations. Missing answers count as failures. On this seed, both thresholds require every question to pass.

## Evidence and next step

The fixture has 14 questions, 11 synthetic transcript turns, eight sessions and two accounts. Ten questions are answerable and four require abstention. An independent manual review checked every answer and citation. All 13 focused tests passed. A separate CLI check rejected exactly four deliberately corrupted submissions with future, wrong-account, superseded or incomplete evidence. It accepted a valid alternative citation.

These results establish evaluator behavior. After beta acceptance, build the first account-timeline answer path and score its independently generated answers. The full phase calls for at least 95% faithful cited answers on roughly 200 questions, briefs rendered in under three seconds, and nudges verified by a fake-clock end-to-end test. [Phase 7 gates](../../ROADMAP.md#phase-7-memory-commitments-and-briefs-weeks-17-19)

[ADR 0054](0054-local-account-timeline.md) subsequently moved the first local answer path ahead of beta acceptance.
