// The memory reader eval (Phase 7 WP1; ADR 0057), offline: every question of a fixture through
// @earshot/agent/memory on cassettes, the checks in code, and the unchanged scorer. $0 and
// deterministic: the cassettes answer, no provider does.
//
//   pnpm --filter @earshot/evals eval:memory-model --offline [--provider anthropic|groq|all]
//     [--cassettes <dir>] [--fixture memory/independent.v1.json] [--out <dir>] [--check]
//     [--summary ["$GITHUB_STEP_SUMMARY"]]
//
// - With no `--cassettes`, it replays the synthetic cassettes (memory:gen): v1's reference answers
//   and the seeded faults. `--check` exits 1 unless, for both providers, every reference answer is
//   kept as the oracle gave it, the scorer gives them 200/200, every seeded fault is caught (an
//   extra citation of a real turn by the scorer), and no request missed its cassette. CI's `checks`
//   job runs `--check --summary`.
// - `--cassettes <dir>` replays a recorded run (memory:live --record <dir>): <dir>/<provider>.json.
//   It's scored, not gated; questions not yet recorded count as missing.
// - Either way it writes each provider's candidate file, which `eval:memory --answers` scores the
//   same way: <out>/memory-model.<provider>.answers.json (out/memory-model/ by default).
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { LlmProvider } from "@earshot/core";
import { EVAL_PROVIDERS } from "../src/generate";
import {
  candidateRow,
  type MemoryModelMetrics,
  memoryModelGateFailures,
  memoryModelMarkdown,
  memoryModelMetrics,
  replayMemoryModel,
} from "../src/memory/model";
import { appendSummary, flag, parseArgs, userPath } from "./args";
import {
  MEMORY_FIXTURE,
  MEMORY_OUT_DIR,
  readMemoryCassettes,
  readMemoryFixture,
  readMemoryLabels,
} from "./memory-io";

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2), ["check", "offline"], ["summary"]);
  if (!args.flags.has("offline")) {
    throw new Error(
      "This eval only replays cassettes: pass --offline. memory:live asks real models.",
    );
  }
  const chosen = flag(args, "provider") ?? "all";
  const providers: LlmProvider[] =
    chosen === "all"
      ? [...EVAL_PROVIDERS]
      : EVAL_PROVIDERS.filter((provider) => provider === chosen);
  if (providers.length === 0) throw new Error("--provider is anthropic, groq, or all");
  const recorded = flag(args, "cassettes");
  const fixturePath = flag(args, "fixture");
  if (!recorded && fixturePath && userPath(fixturePath) !== fileURLToPath(MEMORY_FIXTURE)) {
    throw new Error(
      "The synthetic cassettes are v1's: give --cassettes <dir> for another fixture.",
    );
  }
  if (recorded && args.flags.has("check")) {
    throw new Error("--check gates the synthetic cassettes; a recorded run is scored, not gated.");
  }
  const fixture = readMemoryFixture(fixturePath ? userPath(fixturePath) : MEMORY_FIXTURE);
  const labels = recorded ? null : readMemoryLabels();
  const files = readMemoryCassettes(recorded ? userPath(recorded) : undefined);
  const out = userPath(
    flag(args, "out") ?? path.join(fileURLToPath(MEMORY_OUT_DIR), "memory-model"),
  );
  mkdirSync(out, { recursive: true });

  const started = performance.now();
  const metrics: Partial<Record<LlmProvider, MemoryModelMetrics>> = {};
  const failures: Record<string, string[]> = {};
  for (const provider of providers) {
    const file = files[provider];
    if (!file) {
      if (!recorded) throw new Error(`no ${provider} memory cassettes; run memory:gen`);
      console.log(`${provider}: no recording in ${recorded}, skipped.`);
      continue;
    }
    const { runs, faultRuns } = await replayMemoryModel(provider, fixture, file.cassettes, labels);
    metrics[provider] = memoryModelMetrics(fixture, runs, faultRuns, labels);
    const rows = runs.map((run) => candidateRow(run.question, run.result));
    const candidate = path.join(out, `memory-model.${provider}.answers.json`);
    writeFileSync(candidate, `${JSON.stringify(rows, null, 2)}\n`);
    console.log(`${provider}: wrote ${candidate}`);
    if (labels) failures[provider] = memoryModelGateFailures(provider, metrics[provider]);
  }
  if (Object.keys(metrics).length === 0) throw new Error("Nothing was replayed.");
  const elapsed = Math.round(performance.now() - started);
  const title = recorded
    ? `Memory reader, recorded run replayed offline (${recorded})`
    : "Memory reader eval: synthetic cassettes, offline (v1, 200 questions, seeded faults)";
  const markdown = `${memoryModelMarkdown(metrics, { title, ...(labels ? { failures } : {}) })}\n\nRan in ${elapsed} ms.`;
  console.log("");
  console.log(markdown);
  const summary = args.flags.get("summary");
  appendSummary(
    typeof summary === "string" ? summary : summary ? process.env.GITHUB_STEP_SUMMARY : undefined,
    markdown,
  );
  const failed = Object.values(failures).some((list) => list.length > 0);
  if (args.flags.has("check") && failed) process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
