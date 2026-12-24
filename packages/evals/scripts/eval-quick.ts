// The quick live check: the live eval's debriefs as text on a model, in minutes (src/quick.ts).
// It spends money on a paid key, so it estimates first, refuses to start above the budget, and sends
// no request that might not fit in what's left of it (src/quick-spend.ts). However it ends, its last
// line is what it cost. The eval-live workflow runs it when "quick" is ticked.
//
//   pnpm --filter @earshot/evals eval:quick --budget 1.00 [--model claude-sonnet-5-6] [--effort medium]
//     [--scripts d001,d002 | next | holdout | fresh-a | fresh-b] [--repeat 3] [--rules <name>] [--words heard|script]
//     [--estimate] [--offline] [--out <dir>] [--summary "$GITHUB_STEP_SUMMARY"]
//
// - `--repeat` plays every script up to three times, on the one budget, and reports the average.
// - `--rules` asks with packages/evals/rules/<name>.md in place of the product's prompt rules.
// - `--estimate` stops after the estimate: no key, no call.
// - `--offline` answers from the scripts instead of a model, with no key and no waiting. It checks the
//   plumbing: with `--words script` it gets every suggestion right. With the words heard it can't,
//   since its quotes are the script's.
// - `--words script` sends the scripts' own words, as if every one had been heard right.
// - `--out` writes quick-report.json and summary.md there. `--summary` takes the estimate only: this
//   step has the key, and only the key check may publish what it wrote.
//
// The key is EVAL_GROQ_KEY or, for a Claude model, EVAL_ANTHROPIC_KEY, and nothing here prints it. The
// report does show what was heard and what the model wrote, so this is for the made-up scripts only,
// never a real debrief.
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
  parseQuickRepeat,
  perfectAnswers,
  quickCaches,
  quickCostUsd,
  quickMarkdown,
  quickProvider,
  quickReport,
  type RefusedAnswers,
  repeatRuns,
  timeAnswers,
  tokenPacedFetch,
} from "../src/quick";
import { keepClaudeErrors, sitOutClaudeLimits } from "../src/quick-claude";
import { createSpend, spendText } from "../src/quick-spend";
import { EvalReport } from "../src/report";
import { createPacer, runSmoke } from "../src/smoke";
import { appendSummary, flag, parseArgs, userPath } from "./args";
import { readRules } from "./rules-io";
import { chosenScripts, runSource } from "./smoke-io";

(globalThis as { AI_SDK_LOG_WARNINGS?: boolean }).AI_SDK_LOG_WARNINGS = false;

/** Run B: where the words come from, and what the score is compared with. */
const BEFORE = new URL("../baselines/live-2026-12-22.report.json", import.meta.url);
const BEFORE_NAME = "Run B, 2026-12-22";

/** Groq's free plan takes 10 requests a minute. Claude gets the smoke eval's slow start, then 60. */
const PACE = { groq: { maxPerMinute: 10, startPerMinute: 10 }, anthropic: {} } as const;
const KEYS = { groq: "EVAL_GROQ_KEY", anthropic: "EVAL_ANTHROPIC_KEY" } as const;

const usd = (amount: number) => `$${amount.toFixed(4)}`;

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2), ["estimate", "offline"]);
  const offline = args.flags.has("offline");
  const model = parseQuickModel(flag(args, "model"));
  const provider = quickProvider(model);
  const effort = parseQuickEffort(flag(args, "effort"), model);
  const repeat = parseQuickRepeat(flag(args, "repeat"));
  const rules = readRules(flag(args, "rules"));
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
  const asked = { scripts, model, effort, repeat, rules: rules?.text ?? null };
  const estimate = estimateQuick(asked);
  const over = estimate.totalUsd > budgetUsd;
  const how = [
    effort === null ? "asked as Earshot asks it" : `${effort} effort`,
    ...(rules ? [`the rules in ${rules.name}`] : []),
    ...(repeat > 1 ? [`${repeat} runs`] : []),
  ].join(", ");
  const freeDay =
    estimate.fitsFreeDay === null
      ? ""
      : ` Groq's free day for this model is ${GROQ_FREE_PLAN.requestsPerDay} requests and ${GROQ_FREE_PLAN.tokensPerDay.toLocaleString("en-US")} tokens${estimate.fitsFreeDay ? "" : ": **on a free key, this won't fit**"}.`;
  const estimateMd = [
    `### Quick check budget: ${over ? "over budget, not starting" : "within budget"}`,
    "",
    `${scripts.length} scripts as text on ${model}, ${how}: ${estimate.requests} requests and at most ${estimate.tokens.toLocaleString("en-US")} tokens, plus any retries. Estimated at most ${usd(estimate.totalUsd)} against a budget of ${usd(budgetUsd)}.${freeDay}`,
    "",
  ].join("\n");
  console.log(estimateMd);
  appendSummary(flag(args, "summary"), estimateMd);
  if (over) throw new Error(`The estimate, ${usd(estimate.totalUsd)}, is over the budget.`);
  if (args.flags.has("estimate")) return;

  const apiKey = offline ? SCENARIO_API_KEY : (process.env[KEYS[provider]]?.trim() ?? "");
  if (apiKey === "") {
    throw new Error(`${KEYS[provider]} isn't set. Use --estimate or --offline for a $0 run.`);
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
  const controller = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => controller.abort(new DOMException("cancelled", "AbortError")));
  }
  const spend = createSpend({
    budgetUsd,
    costUsd: (usage) => quickCostUsd(model, usage),
    onFull: () => controller.abort(new DOMException("budget", "AbortError")),
    // Printed first, so the log still says the most it can have cost if the job is killed.
    onRequest: ({ requests, usd: spent, unreportedUsd }, most) =>
      console.log(
        `Request ${requests + 1}: ${usd(spent + unreportedUsd)} so far, and at most ${usd(most)} for this one`,
      ),
  });
  const timed = timeAnswers(
    spend.guard((input, init) => answering(input, init)),
    times,
    now,
  );
  const errors: string[] = [];
  const paced =
    provider === "groq"
      ? tokenPacedFetch(timed, { tokensPerMinute, now, sleep })
      : sitOutClaudeLimits(keepClaudeErrors(timed, errors), sleep);
  const pacer = createPacer({ ...PACE[provider], now, sleep });
  const out = flag(args, "out");
  const save = (name: string, text: string) => {
    if (!out) return;
    const dir = userPath(out);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, name), `${text}\n`);
  };
  const cost = () =>
    `Cost: ${spendText(spend.totals)}.${offline ? " A rehearsal, so nothing was spent." : ""}`;
  try {
    const createdAt = new Date().toISOString();
    const refused: RefusedAnswers[] = [];
    const runs = await repeatRuns(repeat, budgetUsd, (index, leftUsd) => {
      const kept: RefusedAnswers = new Map();
      refused.push(kept);
      if (repeat > 1) console.log(`Run ${index + 1} of ${repeat}`);
      return runSmoke({
        provider,
        asked: { model, costUsd: (usage) => quickCostUsd(model, usage) },
        scripts,
        recap: false,
        apiKey,
        fetchFor: (script) => {
          if (offline) answering = perfectAnswers(script, provider);
          return keepRefused(askModel(paced, asked), script, kept);
        },
        budgetUsd: leftUsd,
        perCallUsd: estimate.perCallUsd,
        promptCache: quickCaches(model),
        pacer,
        // The waits for a limit happen inside a call, so the product's 8 s would never do.
        retry: { maxAttempts: 3, deadlineMs: 600_000, baseDelayMs: 1_000, maxDelayMs: 15_000 },
        now,
        signal: controller.signal,
        onScript: ({ script, done, of }) => console.log(`${script} done, ${done} of ${of}`),
      });
    });
    const report = quickReport(runs, {
      before,
      ownWords,
      refused,
      errors,
      effort,
      rules: rules?.name ?? null,
      repeat,
      times,
      createdAt,
      source: runSource(),
      rehearsal: offline,
      spend: spend.totals,
    });
    const markdown = quickMarkdown(report, BEFORE_NAME);
    console.log(`\n${markdown}`);
    save("quick-report.json", JSON.stringify(report, null, 2));
    save("summary.md", markdown);
    // A wrong suggestion is a measurement. A run that stopped, or a turn no one answered, isn't one.
    if (!report.complete) process.exitCode = 1;
  } catch (error) {
    save("summary.md", `### Quick check on ${model}: it broke down\n\n**${cost()}**`);
    throw error;
  } finally {
    console.log(cost());
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
