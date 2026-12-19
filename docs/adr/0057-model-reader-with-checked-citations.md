# ADR 0057. Answer account questions with a model on the user's key, and check every citation in code

## Status

Accepted (2026-12-19). It replaces the rule-based reader of [ADR 0054](0054-local-account-timeline.md) and [ADR 0056](0056-cross-turn-timeline-evidence.md) as the path to the Phase 7 gate. The benchmark and scorer of [ADR 0055](0055-independent-timeline-evaluation.md) stay as they are.

## Context

Phase 7's gate asks for cited answers that are at least 95% faithful on a question set. The rule-based reader answers from regular expressions over transcript text. On the frozen 200-question benchmark it gives 45 fully supported answers to 160 answerable questions and abstains correctly on all 40 others. The split by exposure decides the question:

| Histories | Answerable | Fully supported |
|---|---:|---:|
| Nine whose transcripts the implementers saw | 71 | 40 (56%) |
| Twelve they didn't | 89 | 5 (6%) |

Rules written against examples barely transfer to new wording. The remaining failures are wording problems: 55 of 56 schedule and stage questions fail, as do attribution and phrasing variants. A rule for each phrasing can't plausibly reach 95% on histories nobody has seen, and Codex's next steps (schedule amendments, then attribution, then alternative phrasing) are more of the same.

The retrieval measurement in [the first run's results](../../packages/evals/memory/independent.v1.results.md) points the other way. The three most recent turns already hold a complete evidence set for 148 of 160 answerable questions. The reader fails to read evidence it already has. Reading is what language models do well.

The plan named this design from the start: citation-checked answers, with plain full context as the baseline to beat before adding anything more elaborate, and about $2 of API for the phase.

## Decision

1. **A model reads, and code decides what is shown.** Each question is one forced `submit_answer` call on the user's selected provider: Claude Haiku 5.5 or Groq's gpt-oss-20b. The call goes from the browser on the device key ([ADR 0048](0048-device-provider-calls.md)), through the same adapters as extraction and the recap ([ADR 0037](0037-the-recap.md)). The model returns a short answer, or an abstention, and for each supporting turn the turn's label and the words it relied on.
2. **Plain full context first.** The prompt holds every turn of the account up to the question's instant, oldest first. Each turn carries an opaque label and the date it was recorded. Past a token budget, the most recent turns are kept and older turns are added by local BM25 on the question. Embeddings wait for a measured need. None of the providers a user brings offers them, and the complete evidence already fits in context for histories of this size.
3. **Checks in code.** One pure function runs in the browser and in the eval runner:
   - A citation must name a turn that was in the prompt, which means the same account and no later than the question's instant.
   - Each quote must be found in the turn it cites, ignoring case and spacing.
   - An answer without a single located citation becomes an abstention.
   - A date or amount in the answer must be readable from a located quote, or be computed from two or more located values, in which case it is marked as derived.
   - The shown answer links to the quoted words.

   Code can't tell that a real quote was misread or that a relevant turn is missing. The scorer measures those.
4. **Abstention is a first-class answer.** The model is told to abstain when the turns don't establish the answer, and the screen says so plainly.
5. **The rule-based reader is frozen.** It gets no new rules. It stays in the eval as the keyless baseline, so v1's submissions remain reproducible. The product's questions use the model reader. Phase 9's local mode can revisit a keyless reader.
6. **CI stays at $0.** It checks the verifier on synthetic cassettes built from the benchmark's references, with seeded and labelled faults: invented quotes, future or other-account turns, missing support, and values absent from the quotes. Every seeded fault must be caught and every reference answer kept. The model's own quality needs real calls. A live runner has an estimate mode, a budget guard and recorded cassettes, and it runs only with the owner's approval. Recorded cassettes then replay in CI at $0.
7. **The gate is measured on fresh histories.** A new benchmark, v2, is written without access to the reader's prompt or checks and frozen with a digest before its first run. It has about 20 accounts with 8 to 10 debriefs each, plausible distractors, and about 200 questions covering extraction, multi-session reasoning, temporal reasoning, knowledge updates and abstention, in the style of LongMemEval. The scorer and its two 95% thresholds don't change. Reports also give faithfulness: the share of given answers that are correct and fully supported. v1 remains the public development set.

## Options not chosen

- **More rules.** The split above is the evidence against it.
- **Hybrid search with embeddings first.** Recency alone already finds complete evidence on 148 of 160. Embeddings would add a third provider or a local model download, and the plan asks to beat full context before adding search.
- **A memory graph.** The same reason, and more machinery to verify.
- **Model calls on the server.** User keys stay on the device ([ADR 0048](0048-device-provider-calls.md)).
- **Provider-native citations.** They are Anthropic-only and still need checking in code, as the recap found.

## Consequences

- Asking about an account needs an AI key, as capture does. Without one, the account page still shows its timeline, facts and commitments.
- The browser receives the account's turns. They are the user's own data, read under row-level security.
- An answer costs a fraction of a cent. On Claude Haiku 5.5, 200 benchmark questions take about 1,000 input tokens and 150 output tokens each, about $0.05 per run at $0.10 and $0.50 per million tokens. Every run Phase 7 needs on both providers fits under $1. Groq's free tier for gpt-oss-20b allows 1,000 requests and 200,000 tokens a day, which is enough for one run every day or two at $0. Either way needs the owner's key and approval, so the gate's measurement waits on the owner.
- A model can be confidently wrong while quoting real words. The checks bound what can be shown, the fresh benchmark measures the rest, and the screen always shows the quoted words beside the answer.
