// The quick live check: the live eval's 8 debriefs as text on Groq, in minutes (src/quick.ts).
// It spends money on a paid key, so it estimates first, refuses to start above the budget, and
// stops if it passes it. The eval-live workflow runs it when "quick" is ticked.
//
//   pnpm --filter @earshot/evals eval:quick --budget 1.00 [--model openai/gpt-oss-120b] [--effort medium]
//     [--scripts d001,d002] [--words heard|script] [--estimate] [--offline] [--out <dir>] [--summary "$GITHUB_STEP_SUMMARY"]
//
// - `--estimate` stops after the estimate: no key, no call.
// - `--offline` answers from the scripts instead of a model, with no key and no waiting. It checks the
//   plumbing: with `--words script` it gets all 27 right. With the words heard it can't, since its
//   quotes are the script's.
// - `--words script` sends the scripts' own words, as if every one had been heard right.
// - `--out` writes quick-report.json and summary.md there. `--summary` takes the estimate only: this
//   step has the key, and only the key check may publish what it wrote.
//
// The key is EVAL_GROQ_KEY, and nothing here prints it. The report does show what was heard and what
// the model wrote, so this is for the made-up scripts only, never a real debrief.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { SCENARIO_API_KEY } from "@earshot/agent/testing";
import { GROQ_FREE_PLAN, parseBudget, parseLiveScripts } from "../src/live";
import {
  type AnswerTime,
  askModel,
  estimateQuick,
  heardIn,
  heardRight,
  keepRefused,
  parseQuickEffort,
  parseQuickModel,
  perfectAnswers,
  quickCostUsd,
  quickMarkdown,
  quickReport,
  type RefusedAnswers,
  timeAnswers,
  tokenPacedFetch,
} from "../src/quick";
import { EvalReport } from "../src/report";
import { createPacer, runSmoke } from "../src/smoke";
import { appendSummary, flag, parseArgs, userPath } from "./args";
import { chosenScripts, runSource } from "./smoke-io";

(globalThis as { AI_SDK_LOG_WARNINGS?: boolean }).AI_SDK_LOG_WARNINGS = false;

/** Run B: where the words come from, and what the score is compared with. */
const BEFORE = new URL("../baselines/live-2026-12-22.report.json", import.meta.url);
const BEFORE_NAME = "Run B, 2026-12-22";

/** Groq's free plan takes 10 requests a minute. */
const REQUESTS_PER_MINUTE = 10;

const usd = (amount: number) => `$${amount.toFixed(4)}`;

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2), ["estimate", "offline"]);
  const offline = args.flags.has("offline");
  const model = parseQuickModel(flag(args, "model"));
  const effort = parseQuickEffort(flag(args, "effort"));
  const budgetUsd = parseBudget(flag(args, "budget"));
  const before = EvalReport.parse(JSON.parse(readFileSync(BEFORE, "utf8")));
  const words = flag(args, "words") || "heard";
  if (words !== "heard" && words !== "script") throw new Error("--words is heard or script");
  const ownWords = new Set<string>();
  const scripts = chosenScripts(parseLiveScripts(flag(args, "scripts")).join(",")).map((script) => {
    const heard = words === "heard" ? heardIn(before, script) : null;
    if (!heard) ownWords.add(script.id);
    return heard ?? heardRight(script);
  });
  const estimate = estimateQuick(scripts, model, effort);
  const over = estimate.totalUsd > budgetUsd;
  const estimateMd = [
    `### Quick check budget: ${over ? "over budget, not starting" : "within budget"}`,
    "",
    `${scripts.length} scripts as text on ${model}, ${effort} effort: ${estimate.requests} requests and at most ${estimate.tokens.toLocaleString("en-US")} tokens, plus any retries. Estimated at most ${usd(estimate.totalUsd)} against a budget of ${usd(budgetUsd)}. Groq's free day for this model is ${GROQ_FREE_PLAN.requestsPerDay} requests and ${GROQ_FREE_PLAN.tokensPerDay.toLocaleString("en-US")} tokens${estimate.fitsFreeDay ? "" : ": **on a free key, this won't fit**"}.`,
    "",
  ].join("\n");
  console.log(estimateMd);
  appendSummary(flag(args, "summary"), estimateMd);
  if (over) throw new Error(`The estimate, ${usd(estimate.totalUsd)}, is over the budget.`);
  if (args.flags.has("estimate")) return;

  const apiKey = offline ? SCENARIO_API_KEY : (process.env.EVAL_GROQ_KEY?.trim() ?? "");
  if (apiKey === "") {
    throw new Error("EVAL_GROQ_KEY isn't set. Use --estimate or --offline for a $0 run.");
  }
  const tokensPerMinute = Number(
    process.env.EVAL_LIVE_GROQ_TPM?.trim() || GROQ_FREE_PLAN.tokensPerMinute,
  );
  // A rehearsal keeps its waits on a clock of its own, and says how long they'd have been.
  let clock = 0;
  const now = offline ? () => clock : Date.now;
  const sleep = async (ms: number, signal?: AbortSignal | null) => {
    if (offline) clock += ms;
    else await wait(ms, undefined, signal ? { signal } : {});
  };
  let answering: typeof globalThis.fetch = globalThis.fetch;
  const times: AnswerTime[] = [];
  const timed = timeAnswers((input, init) => answering(input, init), times, now);
  const paced = tokenPacedFetch(timed, { tokensPerMinute, now, sleep });
  const controller = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => controller.abort(new DOMException("cancelled", "AbortError")));
  }
  const createdAt = new Date().toISOString();
  const refused: RefusedAnswers = new Map();
  const run = await runSmoke({
    provider: "groq",
    asked: { model, costUsd: (usage) => quickCostUsd(model, usage) },
    scripts,
    recap: false,
    apiKey,
    fetchFor: (script) => {
      if (offline) answering = perfectAnswers(script);
      return keepRefused(askModel(paced, model, effort), script, refused);
    },
    budgetUsd,
    perCallUsd: estimate.perCallUsd,
    promptCache: false,
    pacer: createPacer({
      maxPerMinute: REQUESTS_PER_MINUTE,
      startPerMinute: REQUESTS_PER_MINUTE,
      now,
      sleep,
    }),
    // Waiting for the free plan happens inside a call, so the product's 8 s would never do.
    retry: { maxAttempts: 3, deadlineMs: 600_000, baseDelayMs: 1_000, maxDelayMs: 15_000 },
    now,
    signal: controller.signal,
    onScript: ({ script, done, of, spentUsd }) =>
      console.log(`${script} (${done} of ${of}); ${usd(spentUsd)} spent`),
  });
  const report = quickReport(run, {
    before,
    ownWords,
    refused,
    effort,
    times,
    createdAt,
    source: runSource(),
    rehearsal: offline,
  });
  const markdown = quickMarkdown(report, BEFORE_NAME);
  console.log(`\n${markdown}`);
  const out = flag(args, "out");
  if (out) {
    const dir = userPath(out);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "quick-report.json"), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(path.join(dir, "summary.md"), `${markdown}\n`);
  }
  // A wrong suggestion is a measurement. A run that stopped, or a turn no one answered, isn't one.
  if (!report.complete) process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
