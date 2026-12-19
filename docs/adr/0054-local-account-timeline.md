# ADR 0054. Run the first account timeline locally before beta acceptance

## Decision

Build a read-only local timeline now, while the owner defers Attio. The owner requested the first account answers against the existing 14-question evaluation. A local browser view and a command-line run can use the same evidence and answer function at zero cost. They need no CRM connection, provider credentials or new storage. Hosted capture, the release decision and the broader Phase 7 features retain their existing gates. This advances the product milestone previously scheduled after beta acceptance in [ADR 0053](0053-memory-eval-seed.md).

Each transcript turn belongs to one account and has a recording time, a source ID and session and utterance references. A question supplies an account, an inclusive cutoff and a prompt. The timeline orders the evidence available by that instant. Each supported answer returns source IDs that can be followed to the quoted words. The local reader uses deterministic extraction so a run can be reproduced without a model. Unsupported questions can return an abstention.

Keep the evaluated prompts and oracle in the evaluation package. The product engine operates on transcript turns and the question text. The command-line adapter generates a candidate file for the existing scorer, which separately compares answers and citations with the frozen reference. Keep misses visible in the run report. A local seed score leaves the roughly 200-question faithfulness, brief latency and nudge checks open.

The first candidate scored 7/14. The revised engine scored 14/14 on the same seed. A later audit corrected the delivery probe’s cutoff. The original March transcript described a May completion. A separate replay recorded after the delivery demonstrated the phrasing gap. [Every answer, its citations and the remaining gaps](../../packages/evals/memory/timeline.v1.results.md)

[ADR 0057](0057-model-reader-with-checked-citations.md) replaces this reader as the path to the Phase 7 gate. The reader stays frozen as the keyless baseline.
