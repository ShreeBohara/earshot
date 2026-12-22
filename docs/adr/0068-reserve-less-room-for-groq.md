# ADR 0068. Ask Groq for less room, and for more when an answer is cut off

## Status

Accepted (2026-12-22), after the first eight scripts on real providers. It changes the output allowance ADR-0025 set for Groq's extraction, and ADR-0037 for its recap.

## Context

Before Groq starts a request, it holds the prompt and the whole output allowance against the tokens a minute: 8,000 on the free plan. A turn's prompt is about 2,500 tokens and the allowance was 3,072, so a call waited until about 5,600 were free. The 35 calls of that run used about 240 output tokens each, reasoning included, and 394 each in the heaviest script. Some cards took 18 to 40 s, most of it waiting.

## Decision

| Groq | First try | After an answer was cut off | Before |
|---|---|---|---|
| A turn's cards | 1,024 | 3,072 | 3,072 |
| The recap | 1,536 | 2,048 | 2,048 |

**How the first number was chosen.** The longest answer in the 200 debriefs is 601 characters: 241 tokens at 2.5 characters each, a ratio that counts high. Half again for longer wording, 50 for framing, 400 for reasoning at low effort, and a quarter on top make 1,014. These are the smoke eval's own margins. The longest recap, 1,037 characters, comes to 1,340 the same way. A test in `packages/evals/test/smoke-budget.test.ts` fails if a longer debrief outgrows either.

**A cut-off answer is asked for again with the old allowance,** and told to give all of it rather than less. Groq can also refuse an answer it cut off, without always saying why, so any answer that couldn't be read gets the bigger allowance. One that was read and broke a rule doesn't: its length wasn't the problem. The allowance is kept through a rate limit's wait, like the reasons for a refusal (ADR-0066).

## Measured

By arithmetic, a card that waits for the limit starts up to 15 s sooner (2,048 tokens at 133 a second), and a recap up to 4 s. Not measured on Groq yet. The 200 debriefs score the same.

## Why not

- **Smaller still.** 768 would save 2 s more, and cut off a turn with a few cards, which then costs a second request.
- **The memory answers' 4,096.** They have the same slack, but a question that hits the limit starts afresh and would forget that its answer was cut off, so a long one could fail each time. It needs the question's progress kept first.
- **Anthropic.** Its allowances don't hold a call up, so they stay.

## Consequences

- A turn with more than about five cards may need a second request.
- Groq's recorded requests changed, so its cassettes were regenerated offline from the same answers.
