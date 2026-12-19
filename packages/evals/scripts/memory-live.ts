// The memory reader's live run (Phase 7 WP1; ADR 0057): a fixture's questions on a real provider,
// on keys from your environment, under a budget. It spends money, so it's off unless asked for
// twice over (the flag and the keys), and it refuses to start if its worst-case estimate is over
// the budget. Only a person runs it; CI never does.
//
//   pnpm --filter @earshot/evals memory:live --estimate [--provider anthropic|groq|all]
//     [--fixture memory/independent.v1.json] [--record <dir>]
//
//   EARSHOT_MEMORY_LIVE=1 EVAL_ANTHROPIC_KEY=... EVAL_GROQ_KEY=... \
//     pnpm --filter @earshot/evals memory:live [--provider anthropic|groq|all]
//       [--fixture memory/independent.v1.json] [--budget 1] [--record <dir>] [--pace-ms <ms>]
//       [--out <dir>]
//
// - `--estimate` prints the tokens and the worst-case cost and stops: no key, no network. With
//   `--record <dir>` it prices only the questions not yet recorded there.
// - `--budget` is in dollars: $1 unless given, at most $2. The run refuses to start if the worst
//   case is over it, and stops before any question whose ceiling (both calls at the output limit,
//   a quarter more), added to what was billed so far, would pass it.
// - `--record <dir>` keeps each provider's answers as cassettes in <dir>/<provider>.json, written
//   after every question, for `eval:memory-model --offline --cassettes <dir>` to replay at $0. The
//   recorder keeps no request headers (where the key travels) and refuses any interaction holding
//   8 characters of a key. Questions already in the directory aren't asked again: a run that
//   stopped (the budget, Groq's daily limit) resumes where it left off.
// - `--pace-ms` is the gap between request starts (none on Anthropic and 15 s on Groq unless
//   given). A 429 waits its Retry-After.
// - It writes each provider's candidate file for the scorer and a summary to <out>
//   (out/memory-live/ unless given), and prints numbers and fixed codes only: never a key, a
//   prompt, or an answer's words.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LLM_MODELS } from "@earshot/agent";
import {
  CASSETTE_VERSION,
  type Cassette,
  type CassetteFile,
  createRecordingFetch,
  type RecordingFetch,
} from "@earshot/agent/testing";
import type { LlmProvider } from "@earshot/core";
import { EVAL_PROVIDERS } from "../src/generate";
import {
  estimateMemoryLive,
  MEMORY_LIVE_DEFAULT_BUDGET_USD,
  memoryEstimateMarkdown,
  memoryLiveMarkdown,
  planMemoryLive,
  runMemoryLive,
} from "../src/memory/model";
import { serializeCassetteFile } from "../src/understanding";
import { flag, parseArgs, userPath } from "./args";
import {
  MEMORY_FIXTURE,
  MEMORY_OUT_DIR,
  readMemoryFixture,
  recordedCassettePath,
} from "./memory-io";

(globalThis as { AI_SDK_LOG_WARNINGS?: boolean }).AI_SDK_LOG_WARNINGS = false;

/** A recording directory's cassettes for a provider, or an empty file to start one. */
function readRecording(dir: string, provider: LlmProvider): CassetteFile {
  const file = recordedCassettePath(dir, provider);
  if (!existsSync(file)) {
    return {
      version: CASSETTE_VERSION,
      provider,
      model: LLM_MODELS[provider],
      source: "recorded",
      cassettes: {},
    };
  }
  const parsed = JSON.parse(readFileSync(file, "utf8")) as CassetteFile;
  if (parsed.provider !== provider || parsed.model !== LLM_MODELS[provider]) {
    throw new Error(`${file} was recorded on ${parsed.provider}/${parsed.model}, not this model.`);
  }
  return parsed;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2), ["estimate"]);
  const chosen = flag(args, "provider") ?? "all";
  const providers: LlmProvider[] =
    chosen === "all"
      ? [...EVAL_PROVIDERS]
      : EVAL_PROVIDERS.filter((provider) => provider === chosen);
  if (providers.length === 0) throw new Error("--provider is anthropic, groq, or all");
  const fixtureFile = flag(args, "fixture");
  const fixturePath = fixtureFile ? userPath(fixtureFile) : fileURLToPath(MEMORY_FIXTURE);
  const fixtureName = path.basename(fixturePath);
  const fixture = readMemoryFixture(fixturePath);
  const recordDir = flag(args, "record") ? userPath(flag(args, "record") as string) : null;
  const recordings = new Map<LlmProvider, CassetteFile>();
  if (recordDir) {
    for (const provider of providers) recordings.set(provider, readRecording(recordDir, provider));
  }
  const recordedIds = (provider: LlmProvider) =>
    new Set(Object.keys(recordings.get(provider)?.cassettes ?? {}));

  if (args.flags.has("estimate")) {
    const estimates = providers.map((provider) =>
      estimateMemoryLive(provider, fixture, recordedIds(provider)),
    );
    console.log(memoryEstimateMarkdown(estimates, fixtureName));
    return;
  }

  const budget = flag(args, "budget");
  const plan = planMemoryLive({
    providers,
    fixture,
    budgetUsd: budget === undefined ? MEMORY_LIVE_DEFAULT_BUDGET_USD : Number(budget),
    env: process.env,
    recorded: Object.fromEntries(providers.map((provider) => [provider, recordedIds(provider)])),
  });
  console.log(memoryEstimateMarkdown(plan.estimates, fixtureName));
  if (!plan.ok) throw new Error(plan.refusal);

  const pace = flag(args, "pace-ms");
  const recorders = new Map<string, RecordingFetch>();
  const report = await runMemoryLive(plan, {
    ...(pace === undefined ? {} : { paceMs: Number(pace) }),
    recorded: Object.fromEntries(
      [...recordings].map(([provider, file]) => [provider, file.cassettes]),
    ),
    fetchFor: (provider, question) => {
      if (!recordDir) return fetch;
      const recorder = createRecordingFetch(fetch, Object.values(plan.keys));
      recorders.set(`${provider}\n${question}`, recorder);
      return recorder.fetch;
    },
    onAnswer: ({ provider, question, result, keep }) => {
      const status = result.failure ? `failed (${result.failure.code})` : result.answer?.status;
      console.log(`${provider} ${question}: ${status}, $${result.costUsd.toFixed(6)}`);
      const recorder = recorders.get(`${provider}\n${question}`);
      const file = recordings.get(provider);
      if (!recordDir || !recorder || !file || !keep) return;
      const cassette: Cassette = {
        name: question,
        description: `Recorded live: ${provider}'s answer to ${question}.`,
        interactions: recorder.interactions(),
      };
      const next: CassetteFile = {
        ...file,
        cassettes: { ...file.cassettes, [question]: cassette },
      };
      recordings.set(provider, next);
      mkdirSync(recordDir, { recursive: true });
      writeFileSync(recordedCassettePath(recordDir, provider), serializeCassetteFile(next));
    },
  });

  const out = userPath(
    flag(args, "out") ?? path.join(fileURLToPath(MEMORY_OUT_DIR), "memory-live"),
  );
  mkdirSync(out, { recursive: true });
  for (const result of report.providers) {
    const candidate = path.join(out, `memory-live.${result.provider}.answers.json`);
    writeFileSync(candidate, `${JSON.stringify(result.rows, null, 2)}\n`);
    console.log(`${result.provider}: wrote ${candidate}`);
  }
  const markdown = memoryLiveMarkdown(report, fixtureName);
  writeFileSync(path.join(out, "memory-live.md"), `${markdown}\n`);
  console.log("");
  console.log(markdown);
  if (recordDir) {
    console.log("");
    console.log(`Recorded in ${recordDir}: review it before keeping it.`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
