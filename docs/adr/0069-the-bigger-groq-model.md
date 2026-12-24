# ADR 0069. Use Groq's bigger model, and keep a question about an account inside its free minute

## Status

Accepted (2026-12-22). It replaces `gpt-oss-20b` in ADR-0025, ADR-0037 and ADR-0057, and ADR-0057's context budget.

## Context

The quick check (ADR-0026) ran both models on Run B's scripts, then the bigger one on eight that nobody had tuned on.

| Scripts | Model, effort | Right | Wrong | Missed |
|---|---|---|---|---|
| Run B's, without `d018` | `gpt-oss-20b`, low | 12 of 24 | 8 | 7 |
| | `gpt-oss-120b`, low | 17 of 24 | 8 | 2 |
| Eight new ones | `gpt-oss-120b`, low | 15 of 25 | 10 | 6 |
| | `gpt-oss-120b`, medium | 20 of 25 | 12 | 3 |

Each is one run, so a difference of one or two may be chance.

Groq's docs (2026-12-22) give both models the same limits (100 requests and 200,000 tokens a day, 8,000 a minute, counted per model) and the same strict structured output. `gpt-oss-120b` costs $0.33 a million tokens in, $0.17 cached and $0.71 out, about twice the smaller one. In those runs it answered in 0.5 s at the median and 0.8 s at the longest.

## Decision

- **`openai/gpt-oss-120b` at low effort is the Groq model** for cards, recaps and answers about an account. Medium found more and also made more needless cards, so it stays an option of the quick check until the rules are better. It used up to 1,276 tokens an answer, more than the 1,024 a turn asks for first (ADR-0068). Low used up to 315.
- **There is one Groq model, not a choice.** A picker would ask a rep something only our measurements can answer. `gpt-oss-20b` keeps its price row, so a session that ran on it still shows its cost.
- **A question about an account always fits one minute.** Groq refuses a request whose prompt and output allowance pass the minute's 8,000 tokens, and waiting doesn't help. With 6,000 tokens of history, the rules, the schema and an allowance of 4,096, a long history came to over 10,000. The history now gets 4,000, about 85 turns, and the answer 2,048. Older turns are still found by the question's words.

## Measured

| | Prompt | Allowance | Together |
|---|---|---|---|
| A turn's cards, a real run's average | 3,519 | 1,024 | 4,543 |
| The longest recap of the 200 debriefs, estimated high | 2,446 | 1,536 | 3,982 |
| A question with a full history, at 3.5 characters a token | about 5,200 | 2,048 | about 7,200 |

A test in `packages/agent/test/memory.test.ts` fails if a question could outgrow the minute. No history in either benchmark reaches 4,000 tokens, so their questions are unchanged. The 200 debriefs score as before, which shows only that nothing broke: their answers were made in advance, not by the model.

## Consequences

- A debrief costs about twice as much on Groq at list price, still a fraction of a cent for its cards. The free plan covers the same number.
- The recorded Groq requests name the model, so they were regenerated offline from the same answers. The recap baseline's cost per recap rose with the price; nothing else in it moved.
- In a prompt, a field that may be null now reads `string | null`. It read `string,null`.
- A tab opened before this change still names the old model and needs a reload.
