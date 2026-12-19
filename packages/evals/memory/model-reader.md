# The model reader: estimate, record, replay

The model reader ([ADR 0057](../../../docs/adr/0057-model-reader-with-checked-citations.md)) asks one model per question and checks every citation in code. This page says how to measure it.

**There are no live numbers yet.** Nobody has run the reader on a real model. The only numbers so far come from the synthetic cassettes, and they test the checks, not the model.

## The $0 gate in CI

`eval:memory-model --offline --check` replays v1's 200 questions through `answerQuestion` and the checks on both adapters. The cassettes answer with the oracle: the reference answer, citing its first support set in the turns' own words. Seeded faults are mixed in on 10% of the questions each fault fits.

| Provider  | Reference answers kept |  Scorer | Invented quote | Label not in the prompt | Value in no quote | No citations | Extra citation (scorer) |
| --------- | ---------------------: | ------: | -------------: | ----------------------: | ----------------: | -----------: | ----------------------: |
| anthropic |                200/200 | 200/200 |          16/16 |                   16/16 |               5/5 |        16/16 |                   14/14 |
| groq      |                200/200 | 200/200 |          16/16 |                   16/16 |               5/5 |        16/16 |                   14/14 |

An extra citation of a real but irrelevant turn quotes real words, so code keeps it. It counts as caught when the scorer fails its question for an unsupported citation. Regenerate the cassettes with `pnpm --filter @earshot/evals memory:gen` after changing v1, the generator, or the reader's prompt, tool or request. A test fails until you do.

## Estimate

```sh
pnpm --filter @earshot/evals memory:live --estimate
```

This reads no key and makes no request. On v1 it estimates:

| Provider                   | Questions | Input tokens | Output tokens | Worst case | Ceiling |
| -------------------------- | --------: | -----------: | ------------: | ---------: | ------: |
| anthropic/claude-haiku-5-5 |       200 |      355,600 |        27,920 |    $0.1275 | $0.6047 |
| groq/openai/gpt-oss-20b    |       200 |      355,600 |       107,920 |    $0.1504 | $0.6839 |

Token counts are for one call per question. The worst case assumes every question also needs its validation retry, plus 25%. The ceiling assumes both calls use the whole output limit. Groq's price is what the price table says; its free tier costs nothing.

## Record

A live run spends money, so it needs the flag, the key and your approval:

```sh
EARSHOT_MEMORY_LIVE=1 EVAL_ANTHROPIC_KEY=... \
  pnpm --filter @earshot/evals memory:live --provider anthropic --record recordings/v1
```

- The budget is $1 unless `--budget` says otherwise, and at most $2. The run won't start if its worst case is over the budget. Before each question, it reserves that question's ceiling (both calls at the output limit, plus 25%) on top of what the provider has actually billed. It stops if that would pass the budget, so long answers can't overspend.
- `--record <dir>` writes `<dir>/<provider>.json` after every question. The recorder keeps no request headers and refuses any interaction holding part of a key. Review the file before keeping it.
- A run that stops can be resumed with the same `--record` directory. It skips the questions already recorded. Groq's free tier allows about 200,000 tokens a day, so a full v1 run there takes two or three days. Requests to Groq are 15 s apart unless `--pace-ms` says otherwise, and a 429 waits for its Retry-After.
- Each provider's candidate file and a summary go to `out/memory-live/`. The summary has numbers only.

## Replay

```sh
pnpm --filter @earshot/evals eval:memory-model --offline --cassettes recordings/v1
pnpm --filter @earshot/evals eval:memory \
  --answers out/memory-model/memory-model.anthropic.answers.json
```

The replay costs $0 and gives the same answers as the recording. It scores the recording but doesn't gate it. Questions not yet recorded count as missing.

## The gate run on fresh.v2

The Phase 7 gate is measured on `fresh.v2.json`, frozen after a blind review ([datasheet](fresh.v2.md)). It has no synthetic cassettes, so each command names the fixture. Run them from the repository's root: paths resolve from where you run pnpm.

```sh
pnpm --filter @earshot/evals memory:live --estimate --provider anthropic \
  --fixture packages/evals/memory/fresh.v2.json

EARSHOT_MEMORY_LIVE=1 EVAL_ANTHROPIC_KEY=... \
  pnpm --filter @earshot/evals memory:live --provider anthropic --budget 1 \
  --fixture packages/evals/memory/fresh.v2.json --record recordings/v2

pnpm --filter @earshot/evals eval:memory-model --offline \
  --fixture packages/evals/memory/fresh.v2.json --cassettes recordings/v2
pnpm --filter @earshot/evals eval:memory --fixture packages/evals/memory/fresh.v2.json \
  --answers packages/evals/out/memory-model/memory-model.anthropic.answers.json
```

On Claude Haiku 5.5 the estimate is 556,447 input and 60,959 output tokens for one call per question, and $0.2191 in the worst case. On Groq's free tier a run takes three or four days. Under the current checks a reader can score at most 197/200 and 157/160 on v2: three reference answers rest on "fifty-seven five", spoken shorthand for 57,500, which the checks can't read.
