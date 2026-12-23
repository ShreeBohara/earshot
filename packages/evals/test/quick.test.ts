// The quick live check: Run B's words reach the model, the model asked is the one chosen, the score
// is the live eval's, and Groq's limits cost time rather than suggestions.
import { readFileSync } from "node:fs";
import { SCENARIO_API_KEY } from "@earshot/agent/testing";
import { describe, expect, it } from "vitest";
import { debrief } from "../src/debriefs";
import { LIVE_SCRIPTS } from "../src/live";
import {
  askModel,
  estimateQuick,
  heardIn,
  heardRight,
  parseQuickModel,
  perfectAnswers,
  QUICK_MODELS,
  type QuickModel,
  quickCostUsd,
  quickMarkdown,
  quickReport,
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
const [SMALL, BIG] = QUICK_MODELS;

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
  model: QuickModel = SMALL,
) {
  const clock = fakeClock();
  const run = await runSmoke({
    provider: "groq",
    asked: { model, costUsd: (usage) => quickCostUsd(model, usage) },
    scripts,
    recap: false,
    apiKey: SCENARIO_API_KEY,
    fetchFor: (script) => askModel(fetchFor(script), model),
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
    rehearsal: true,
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
    const report = await check([script], () => spy, BIG);
    expect(bodies.map((body) => JSON.parse(body).model)).toEqual([BIG, BIG, BIG, BIG]);
    expect(bodies[1]).toContain(
      "expansion deal to $42,000. And move it to presentation scheduled.",
    );
    expect(report.model).toBe(BIG);
    expect(report.costUsd).toBeCloseTo(quickCostUsd(BIG, report.usage), 8);
    expect(report.costUsd).toBeGreaterThan(1.9 * quickCostUsd(SMALL, report.usage));
  });

  it("says why an answer was refused, never what it said", async () => {
    const script = heardRight(debrief("d023"));
    const answers = perfectAnswers(script);
    let calls = 0;
    const refusing = (async (input, init) => {
      if (++calls > 1) return answers(input, init);
      const failed_generation = JSON.stringify([
        {
          name: "submit_proposals",
          arguments: { proposals: [{ type: "note", target: "SECRET" }] },
        },
      ]);
      return Response.json(
        { error: { message: "no", code: "tool_use_failed", failed_generation } },
        { status: 400 },
      );
    }) as Fetch;
    const report = await check([script], () => refusing);
    expect(report.results[0]?.score.right).toBe(3);
    expect(report.results[0]?.turns[0]?.rejections.length).toBeGreaterThan(0);
    expect(quickMarkdown(report, "Run B")).toMatch(/turn 1: Groq refused \S+ \(\w+\)/);
    expect(JSON.stringify(report)).not.toContain("SECRET");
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
      const estimate = estimateQuick(SCRIPTS, model);
      expect(estimate).toMatchObject({ requests: 31, tokens: 136_400, fitsFreeDay: true });
      expect(estimate.totalUsd).toBeLessThan(0.07);
    }
    expect(parseQuickModel("")).toBe(SMALL);
    expect(() => parseQuickModel("openai/gpt-oss-7b")).toThrow(/--model is/);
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
