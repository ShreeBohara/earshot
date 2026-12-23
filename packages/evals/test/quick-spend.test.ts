// The quick check's budget is a promise: whatever the provider does, what it bills can't pass it.
import { SCENARIO_API_KEY } from "@earshot/agent/testing";
import { describe, expect, it } from "vitest";
import { debrief } from "../src/debriefs";
import { LIVE_SCRIPTS } from "../src/live";
import {
  askModel,
  estimateQuick,
  heardRight,
  QUICK_MODELS,
  type QuickModel,
  quickCaches,
  quickCostUsd,
  quickMarkdown,
  quickProvider,
  quickReport,
  repeatRuns,
} from "../src/quick";
import { sitOutClaudeLimits } from "../src/quick-claude";
import { createSpend, mostUsd, type SpendTotals, spendText } from "../src/quick-spend";
import { createPacer, runSmoke } from "../src/smoke";

const [GROQ, , HAIKU, SONNET] = QUICK_MODELS;
const SCRIPTS = LIVE_SCRIPTS.map((id) => heardRight(debrief(id)));

type Fetch = typeof globalThis.fetch;
type Asked = { max_tokens: number };

const costOf = (model: QuickModel) => (usage: Parameters<typeof quickCostUsd>[1]) =>
  quickCostUsd(model, usage);
const claudeUsage = (input: number, output: number, write = 0, read = 0) => ({
  input_tokens: input,
  output_tokens: output,
  cache_creation_input_tokens: write,
  cache_read_input_tokens: read,
});

/** An answer with no call in it, so the product asks again. */
const useless = (usage: object) =>
  Response.json({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: SONNET,
    content: [{ type: "text", text: "No." }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage,
  });

/** One check as scripts/eval-quick.ts puts it together, on a clock that only the waits move. */
async function play(model: QuickModel, network: Fetch, budgetUsd: number, repeat = 3) {
  let at = 0;
  const now = () => at;
  const sleep = async (ms: number) => {
    at += ms;
  };
  const controller = new AbortController();
  const before: { totals: SpendTotals; mostUsd: number }[] = [];
  const spend = createSpend({
    budgetUsd,
    costUsd: costOf(model),
    onFull: () => controller.abort(new DOMException("budget", "AbortError")),
    onRequest: (totals, most) => before.push({ totals, mostUsd: most }),
  });
  const patient = sitOutClaudeLimits(spend.guard(network), sleep);
  const pacer = createPacer({ now, sleep });
  const effort = model === HAIKU ? null : "medium";
  const { perCallUsd } = estimateQuick({ scripts: SCRIPTS, model, effort });
  const runs = await repeatRuns(repeat, budgetUsd, (_index, leftUsd) =>
    runSmoke({
      provider: quickProvider(model),
      asked: { model, costUsd: costOf(model) },
      scripts: SCRIPTS,
      recap: false,
      apiKey: SCENARIO_API_KEY,
      fetchFor: () => askModel(patient, { model, effort }),
      budgetUsd: leftUsd,
      perCallUsd,
      promptCache: quickCaches(model),
      pacer,
      sleep,
      now,
      random: () => 0.5,
      signal: controller.signal,
    }),
  );
  const report = quickReport(runs, {
    before: { version: 1, createdAt: "", results: [] } as never,
    ownWords: new Set(SCRIPTS.map(({ id }) => id)),
    createdAt: "2026-12-22T00:00:00.000Z",
    source: "test",
    effort,
    repeat,
    rehearsal: false,
    spend: spend.totals,
  });
  return { totals: spend.totals, before, report, markdown: quickMarkdown(report, "Run B") };
}

describe("a quick check's budget", () => {
  it("holds when every answer is useless and uses every token it may", async () => {
    for (const [model, budgetUsd] of [
      [SONNET, 1],
      [HAIKU, 0.05],
    ] as const) {
      let billed = 0;
      const network = (async (_input, init) => {
        const body = String(init?.body);
        // More input than there is, and all of it at the dearest price.
        const input = Math.ceil(body.length / 2);
        const output = (JSON.parse(body) as Asked).max_tokens;
        const cached = quickCaches(model);
        billed += quickCostUsd(model, {
          inputTokens: input,
          cachedInputTokens: 0,
          cacheWriteTokens: cached ? input : 0,
          outputTokens: output,
          reasoningTokens: 0,
        });
        return useless(cached ? claudeUsage(0, output, input) : claudeUsage(input, output));
      }) as Fetch;
      const { totals, before, report, markdown } = await play(model, network, budgetUsd);
      expect(billed).toBeLessThanOrEqual(budgetUsd);
      expect(totals.usd).toBeCloseTo(billed, 10);
      expect(totals).toMatchObject({ unreported: 0, unreportedUsd: 0, full: true });
      // It stopped because the next one might not have fitted, and not long before.
      expect(billed + (before.at(-1)?.mostUsd ?? 0)).toBeGreaterThan(budgetUsd * 0.99);
      expect(report).toMatchObject({ complete: false, requests: totals.requests });
      expect(report.costUsd).toBe(totals.usd);
      expect(markdown).toContain("**It didn't finish: budget.**");
      expect(markdown).toContain(`**Cost: ${spendText(totals)}.**`);
    }
  });

  it("holds when requests are billed and their answers never arrive", async () => {
    let billed = 0;
    const network = (async (_input, init) => {
      const { max_tokens } = JSON.parse(String(init?.body)) as Asked;
      billed += quickCostUsd(SONNET, {
        inputTokens: 9_000,
        cachedInputTokens: 0,
        cacheWriteTokens: 9_000,
        outputTokens: max_tokens,
        reasoningTokens: 0,
      });
      // As Node's `fetch` says it, which the product tries again.
      throw new TypeError("fetch failed", { cause: new Error("ECONNRESET") });
    }) as Fetch;
    const { totals, markdown } = await play(SONNET, network, 0.3);
    expect(totals.usd).toBe(0);
    expect(totals.requests).toBe(2);
    expect(totals.unreported).toBe(2);
    expect(totals.unreportedUsd).toBeGreaterThanOrEqual(billed);
    expect(totals.unreportedUsd).toBeLessThanOrEqual(0.3);
    expect(markdown).toContain(`more for 2 requests that never said.**`);
  });

  it("sends nothing when the first request might not fit", async () => {
    let sent = 0;
    const network = (async () => {
      sent++;
      return useless(claudeUsage(1, 1));
    }) as Fetch;
    const { totals, markdown } = await play(SONNET, network, 0.01);
    expect(sent).toBe(0);
    expect(totals).toMatchObject({ requests: 0, usd: 0, full: true });
    expect(markdown).toContain("**It didn't finish: budget.**");
    expect(markdown).toContain("**Cost: $0.0000 at list price for 0 requests.**");
  });
});

describe("what a request cost", () => {
  const ask = JSON.stringify({ model: SONNET, max_tokens: 100, messages: [] });
  const one = async (model: QuickModel, answer: () => Response | Promise<Response>) => {
    const spend = createSpend({ budgetUsd: 1, costUsd: costOf(model), onFull: () => {} });
    const send = spend.guard((async () => answer()) as Fetch);
    await send("https://provider.test", { method: "POST", body: ask }).catch(() => {});
    return spend.totals;
  };
  const most = mostUsd(ask, costOf(SONNET));

  it("is by the usage reported, cached tokens at their own price", async () => {
    const { usd, usage, unreported } = await one(SONNET, () =>
      useless(claudeUsage(1_000, 200, 3_000, 5_000)),
    );
    expect(usage).toMatchObject({ inputTokens: 9_000, outputTokens: 200 });
    expect(usd).toBeCloseTo((1_000 * 2 + 200 * 10 + 3_000 * 2.5 + 5_000 * 0.1) / 1e6, 12);
    expect(unreported).toBe(0);
    const groq = await one(GROQ, () =>
      Response.json({
        usage: {
          prompt_tokens: 1_000,
          completion_tokens: 100,
          prompt_tokens_details: { cached_tokens: 400 },
        },
      }),
    );
    expect(groq.usd).toBeCloseTo((600 * 0.33 + 400 * 0.17 + 100 * 0.71) / 1e6, 12);
  });

  it("is nothing for a request turned down, and the most it can be when nobody says", async () => {
    const error = (status: number, body: object = { type: "invalid_request_error" }) =>
      Response.json({ error: body }, { status });
    for (const status of [400, 401, 404, 413, 429, 529]) {
      expect(await one(SONNET, () => error(status))).toMatchObject({ usd: 0, unreported: 0 });
    }
    for (const answer of [
      () => error(500),
      () => new Response("not json"),
      () => Promise.reject(new TypeError("fetch failed")),
      // Groq's model wrote this one, and Groq doesn't say how long it was.
      () => error(400, { code: "json_validate_failed", failed_generation: "" }),
    ]) {
      const totals = await one(SONNET, answer);
      expect(totals).toMatchObject({ requests: 1, usd: 0, unreported: 1 });
      expect(totals.unreportedUsd).toBeCloseTo(most, 12);
      expect(spendText(totals)).toMatch(
        /^\$0\.0000 at list price for 1 request, and at most \$0\.\d{4} more for 1 request that never said$/,
      );
    }
  });

  it("can't be bounded without a limit on the output", () => {
    expect(() => mostUsd("{}", costOf(SONNET))).toThrow(/must limit its output/);
  });
});
