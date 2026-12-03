# ADR 0055. Measure account memory on independent histories

The 14-question development seed helped debug the reader. It was also used during development, so its perfect score could not establish the Phase 7 faithfulness gate. We chose an independent, synthetic 200-question evaluation before expanding the reader. It runs at zero cost using the local engine and the existing scorer.

Three authors wrote separate sets of account histories and questions without inspecting the answer engine or running it on their examples. They specified the required answers, source sets and cutoffs in advance. Review checked the reference evidence, clarified ambiguous questions and froze the combined corpus before the first run. A digest test preserves that version. The candidate generator strips the expected answers. Both the browser and the generator call the same engine.

Keep the first submission and its failure counts available for comparison. The scorer retains the existing 95% thresholds for overall correctness and supported answers to answerable questions. It exits unsuccessfully when either target is missed. Subsequent iterations informed by published examples are development results. Use fresh unseen histories to confirm generalization before calling the gate met.

[Benchmark and first-run results](../../packages/evals/memory/independent.v1.results.md)
