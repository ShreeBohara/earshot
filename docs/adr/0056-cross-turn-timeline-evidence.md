# ADR 0056. Carry source turns through account timeline calculations

The first independent run recovered complete evidence in the three most recent eligible turns on 148 of 160 answerable questions. The timeline nevertheless produced zero fully supported answers. We chose to improve how the reader relates the facts it already has before changing search or adding a model.

The local browser and the offline runner use the same reader. It first selects one account’s transcript up to the requested instant. It then tracks financial amounts and changes, promises and actual delivery events, and explicit deal-stage returns. Arithmetic and comparisons carry their contributing source IDs into the answer. A direct restatement can support an amount by itself. A stage immediately before a return usually requires both the previous state and the return event. When the reader cannot resolve a required operand or the subject of a comparison, it should abstain.

This incremental design keeps calculations inspectable and runs entirely on the device. The language rules cover a limited range of transcript wording. Keep the first submission, the frozen questions and the original scorer, and publish the new submission alongside them. Evaluate generalization on fresh histories before accepting the Phase 7 gate.

[Question-by-question results](../../packages/evals/memory/cross-turn.v1.results.md)

[ADR 0057](0057-model-reader-with-checked-citations.md) replaces this reader as the path to the Phase 7 gate. The reader stays frozen as the keyless baseline, and its submissions stay published for comparison.
