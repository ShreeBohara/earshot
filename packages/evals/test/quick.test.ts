// The quick live check: Run B's words reach the model, the model asked is the one chosen, the score
// is the live eval's, and Groq's limits cost time rather than suggestions.
import { readFileSync } from "node:fs";
import { SCENARIO_API_KEY } from "@earshot/agent/testing";
import { describe, expect, it } from "vitest";
import { debrief } from "../src/debriefs";
import { LIVE_SCRIPTS } from "../src/live";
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
  QUICK_MODELS,
  type QuickModel,
  type QuickReportOptions,
  quickCostUsd,
  quickMarkdown,
  quickReport,
  type RefusedAnswers,
  timeAnswers,
  tokenPacedFetch,
} from "../src/quick";
import { EvalReport } from "../src/report";
import type { DebriefScript } from "../src/schema";
import { createPacer, runSmoke } from "../src/smoke";

const RUN_B = EvalReport.parse(
  JSON.parse(
    readFileSync(new URL("../baselines/live-2026-12-22.report.json", import.meta.url), "utf8"),
  ),
);
const SCRIPTS = LIVE_SCRIPTS.map(debrief);
const [PRODUCT, OTHER] = QUICK_MODELS;

/** A clock that only the waits move. */
function fakeClock() {
  let at = 0;
  return {
    now: () => at,
    sleep: async (ms: number) => {
      at += ms;
    },
  };
}

type Fetch = typeof globalThis.fetch;

async function check(
  scripts: readonly DebriefScript[],
  fetchFor: (script: DebriefScript) => Fetch,
  model: QuickModel = PRODUCT,
  options: Partial<QuickReportOptions> = {},
) {
  const clock = fakeClock();
  const run = await runSmoke({
    provider: "groq",
    asked: { model, costUsd: (usage) => quickCostUsd(model, usage) },
    scripts,
    recap: false,
    apiKey: SCENARIO_API_KEY,
    fetchFor: (script) => askModel(fetchFor(script), model, options.effort ?? "low"),
    budgetUsd: 1,
    perCallUsd: 0.001,
    promptCache: false,
    pacer: createPacer({ ...clock, maxPerMinute: 60 }),
    sleep: clock.sleep,
    random: () => 0.5,
  });
  return quickReport(run, {
    before: RUN_B,
    ownWords: new Set(),
    createdAt: "2026-12-22T00:00:00.000Z",
    source: "test",
    effort: "low",
    rehearsal: true,
    ...options,
  });
}

describe("the quick check", () => {
  it("scores a perfect model on well-heard words as the live eval would: 27 of 27", async () => {
    const report = await check(SCRIPTS.map(heardRight), perfectAnswers);
    expect(report.complete).toBe(true);
    expect(report.requests).toBe(31);
    const sum = (key: "right" | "expected" | "asked" | "wrong" | "missed") =>
      report.results.reduce((total, { score }) => total + score[key], 0);
    expect([sum("right"), sum("expected")]).toEqual([27, 27]);
    expect([sum("asked"), sum("wrong"), sum("missed")]).toEqual([0, 0, 0]);
    const markdown = quickMarkdown(report, "Run B");
    expect(markdown).toContain("a rehearsal, not a model's score");
    expect(markdown).toContain(
      "**Without d018: 24 of 24 suggestions right, 0 asked, 0 wrong, 0 missed.**",
    );
    expect(markdown).toContain("Earshot was tuned on all of these, so a good score there");
    expect(markdown).toContain(
      "Before (Run B): 13 of 24 suggestions right, 1 asked, 8 wrong, 6 missed.",
    );
  });

  it("asks the model chosen, in the words Run B heard, and prices it as that model", async () => {
    const script = heardIn(RUN_B, debrief("d001")) as DebriefScript;
    const bodies: string[] = [];
    const answers = perfectAnswers(script);
    const spy = (async (input, init) => {
      bodies.push(String(init?.body));
      return answers(input, init);
    }) as Fetch;
    const report = await check([script], () => spy, OTHER, { effort: "medium" });
    expect(bodies.map((body) => JSON.parse(body).reasoning_effort)).toEqual(
      Array(4).fill("medium"),
    );
    expect(quickMarkdown(report, "Run B")).toContain(`on ${OTHER}, medium effort`);
    expect(bodies.map((body) => JSON.parse(body).model)).toEqual([OTHER, OTHER, OTHER, OTHER]);
    expect(bodies[1]).toContain(
      "expansion deal to $42,000. And move it to presentation scheduled.",
    );
    expect(report.model).toBe(OTHER);
    expect(report.costUsd).toBeCloseTo(quickCostUsd(OTHER, report.usage), 8);
    expect(quickCostUsd(PRODUCT, report.usage)).toBeGreaterThan(1.9 * report.costUsd);
  });

  it("shows an answer Groq refused, and why, even when the next one was right", async () => {
    const script = heardRight(debrief("d023"));
    const answers = perfectAnswers(script);
    const wrote = `[{"proposals": "a\`b\n| ${"x".repeat(5_000)}"}]`;
    let calls = 0;
    const refusing = (async (input, init) =>
      ++calls > 1
        ? answers(input, init)
        : Response.json(
            { error: { message: "no", code: "json_validate_failed", failed_generation: wrote } },
            { status: 400 },
          )) as Fetch;
    const refused: RefusedAnswers = new Map();
    const report = await check([script], () => keepRefused(refusing, script, refused), PRODUCT, {
      refused,
    });
    const [first, second] = report.results[0]?.turns ?? [];
    expect(report.results[0]?.score.right).toBe(3);
    expect(first?.rejections.length).toBeGreaterThan(0);
    expect(first?.refused).toHaveLength(1);
    expect(first?.refused[0]).toHaveLength(4_001);
    expect(second?.refused).toEqual([]);
    const markdown = quickMarkdown(report, "Run B");
    expect(markdown).toMatch(/turn 1: Groq refused \S.* \(\w+\)/);
    // On one line, inside its own code marks, and cut.
    const line = markdown.split("\n").find((text) => text.startsWith("  - Groq refused: "));
    expect(line).toMatch(/^ {2}- Groq refused: `\[\{"proposals": "a'b \| x+…`$/);
    expect(line?.length).toBeLessThan(1_100);
    expect(markdown).toContain("- **d023 turn 1** (right in the end), heard `");
    expect(markdown).not.toContain("**d023 turn 2**");
  });

  it("shows what was heard and the cards for a turn that went wrong", async () => {
    const script = heardIn(RUN_B, debrief("d001")) as DebriefScript;
    const report = await check([script], perfectAnswers);
    const turns = report.results[0]?.turns ?? [];
    expect(turns.map(({ heard }) => heard)).toEqual(
      RUN_B.results[0]?.turns.map(({ transcript }) => transcript),
    );
    expect(turns.every(({ cards, proposals }) => cards.length === proposals)).toBe(true);
    const wrong = {
      ...report,
      results: report.results.map((result) => ({
        ...result,
        turns: result.turns.map((turn) => ({ ...turn, problems: turn.index < 2 ? ["off"] : [] })),
      })),
    };
    const markdown = quickMarkdown(wrong, "Run B");
    expect(markdown).toContain(
      "- **d001 turn 1**, heard `Just left Acme Dynamics in Columbus. Dana Lee",
    );
    expect(markdown).toMatch(
      / {2}- card 1: `note on Acme Dynamics \(co_011\), from ".+": body ".+"`/,
    );
    expect(markdown).not.toContain("**d001 turn 3**");
  });

  it("claims no earlier score, and says how the words were heard, for scripts Run B didn't play", async () => {
    const script = heardRight(debrief("d003"));
    const report = await check([script], perfectAnswers, PRODUCT, { ownWords: new Set(["d003"]) });
    const markdown = quickMarkdown(report, "Run B");
    expect(markdown).toContain("**All scripts: 3 of 3 suggestions right, 0 asked");
    expect(markdown).toContain("| Script | Right | Asked | Wrong | Missed | Problems |");
    expect(markdown).toContain("These scripts were sent as written, as if every word had been");
    expect(markdown).not.toMatch(/before\)|Before|d018|tuned|What was heard/);
  });

  it("stops, and says so, when Groq's day has run out", async () => {
    const report = await check([heardRight(debrief("d023"))], () =>
      tokenPacedFetch(
        async () => new Response("{}", { status: 429, headers: { "retry-after": "3600" } }),
        { tokensPerMinute: 8_000, ...fakeClock() },
      ),
    );
    expect(report.complete).toBe(false);
    expect(quickMarkdown(report, "Run B")).toContain("**It didn't finish: rate_limited:");
  });

  it("uses a script's own words when Run B didn't play it, or missed a line", () => {
    expect(heardIn(RUN_B, debrief("d003"))).toBeNull();
    const deaf = structuredClone(RUN_B);
    const turn = deaf.results[0]?.turns[0];
    if (turn) turn.transcript = null;
    expect(heardIn(deaf, debrief("d001"))).toBeNull();
  });

  it("fits a day of Groq's free plan on either model, and knows no other", () => {
    for (const model of QUICK_MODELS) {
      const estimate = estimateQuick(SCRIPTS, model, "low");
      expect(estimate).toMatchObject({ requests: 31, tokens: 136_400, fitsFreeDay: true });
      expect(estimate.totalUsd).toBeLessThan(0.07);
      // Medium effort counts all 1,024 tokens of a first answer.
      expect(estimateQuick(SCRIPTS, model, "medium")).toMatchObject({
        tokens: 155_744,
        fitsFreeDay: true,
      });
    }
    expect(parseQuickModel("")).toBe(PRODUCT);
    expect(() => parseQuickModel("openai/gpt-oss-7b")).toThrow(/--model is/);
    expect(parseQuickEffort("")).toBe("low");
    expect(() => parseQuickEffort("high")).toThrow(/--effort is low or medium/);
  });
});

describe("timeAnswers", () => {
  it("times Groq's answers, without the waits for its limits", async () => {
    const clock = fakeClock();
    const times: AnswerTime[] = [];
    const took = [900, 50, 400, 2_600];
    let calls = 0;
    const groq = (async () => {
      const call = calls++;
      await clock.sleep(took[call] ?? 0);
      if (call === 1) return new Response("{}", { status: 429, headers: { "retry-after": "20" } });
      if (call === 2) return new Response("{}", { status: 400 });
      return Response.json({ usage: { prompt_tokens: 6_000, completion_tokens: 100 + call } });
    }) as Fetch;
    const paced = tokenPacedFetch(timeAnswers(groq, times, clock.now), {
      tokensPerMinute: 8_000,
      ...clock,
    });
    for (let n = 0; n < 3; n++) await paced("https://groq.test");
    expect(times).toEqual([
      { ms: 900, outputTokens: 100 },
      { ms: 400, outputTokens: null },
      { ms: 2_600, outputTokens: 103 },
    ]);
    const report = await check([heardRight(debrief("d023"))], perfectAnswers, PRODUCT, { times });
    expect(quickMarkdown(report, "Run B")).toContain(
      "Groq took 0.9 s to answer at the median and 2.6 s at the longest, without the waits for its limits. The longest answer used 103 tokens, reasoning included; Earshot allows 1,024 on the first try.",
    );
  });
});

describe("tokenPacedFetch", () => {
  const answer = (used: number, cached = 0, headers: Record<string, string> = {}) =>
    Response.json(
      {
        usage: {
          prompt_tokens: used + cached - 200,
          completion_tokens: 200,
          prompt_tokens_details: { cached_tokens: cached },
        },
      },
      { headers },
    );

  /** When each of `count` requests went out, in seconds. */
  async function starts(responses: (n: number) => Response, count: number) {
    const clock = fakeClock();
    const at: number[] = [];
    const paced = tokenPacedFetch(
      async () => {
        at.push(Math.round(clock.now() / 1_000));
        return responses(at.length);
      },
      { tokensPerMinute: 8_000, ...clock },
    );
    const last: Response[] = [];
    for (let n = 0; n < count; n++) last.push(await paced("https://groq.test"));
    return { at, last: last.at(-1) as Response };
  }

  it("waits for what each answer used, less what was cached", async () => {
    // 8,000 a minute is 133 a second, and a request needs room for 5,024.
    expect((await starts(() => answer(2_400), 4)).at).toEqual([0, 0, 14, 32]);
    expect((await starts(() => answer(1_000, 1_400), 5)).at).toEqual([0, 0, 0, 0, 8]);
  });

  it("won't start with a cap that one request could pass", () => {
    const pace = (tokensPerMinute: number) => () =>
      tokenPacedFetch(globalThis.fetch, { tokensPerMinute, ...fakeClock() });
    expect(pace(1_000)).toThrow(/EVAL_LIVE_GROQ_TPM must be at least \d+/);
    expect(pace(Number.NaN)).toThrow(/EVAL_LIVE_GROQ_TPM/);
    expect(pace(8_000)).not.toThrow();
  });

  it("takes Groq's word when it says there's more room", async () => {
    const roomy = () => answer(6_000, 0, { "x-ratelimit-remaining-tokens": "7900" });
    expect((await starts(roomy, 2)).at).toEqual([0, 0]);
  });

  it("holds back a whole request when a refused answer doesn't say what it used", async () => {
    const { at } = await starts(() => new Response("{}", { status: 400 }), 2);
    expect(at).toEqual([0, 15]);
  });

  it("sits out a 429 and sends the request again, but not forever", async () => {
    const limited = () => new Response("{}", { status: 429, headers: { "retry-after": "20" } });
    const once = await starts((n) => (n === 1 ? limited() : answer(1_000)), 1);
    expect(once.at).toEqual([0, 20]);
    expect(once.last.status).toBe(200);
    const always = await starts(limited, 1);
    expect(always.at).toEqual([0, 20, 40, 60]);
    expect(always.last.status).toBe(429);
  });
});
