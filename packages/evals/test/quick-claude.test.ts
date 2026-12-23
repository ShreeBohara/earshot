// The quick check on Claude: Haiku gets the product's own request, Sonnet one it accepts, Anthropic's
// limits cost time, the spend limit ends the run, and other prompt rules go where the product's were.
import { createProposalExtractor, EXTRACTION_OUTPUT_TOKENS } from "@earshot/agent";
import { SCENARIO_API_KEY } from "@earshot/agent/testing";
import { describe, expect, it } from "vitest";
import { readRules, rulesNames } from "../scripts/rules-io";
import { debrief } from "../src/debriefs";
import { LIVE_SCRIPTS } from "../src/live";
import {
  type AnswerTime,
  askModel,
  estimateQuick,
  heardRight,
  keepRefused,
  perfectAnswers,
  QUICK_MODELS,
  type QuickModel,
  quickCaches,
  quickCostUsd,
  quickMarkdown,
  quickProvider,
  quickReport,
  type RefusedAnswers,
  timeAnswers,
} from "../src/quick";
import { keepClaudeErrors, SONNET_PRICE, sitOutClaudeLimits } from "../src/quick-claude";
import { ASK_SENTENCE, PRODUCT_RULES, parseRules, parseRulesName } from "../src/quick-rules";
import type { DebriefScript } from "../src/schema";
import { createPacer, runSmoke } from "../src/smoke";

const [GROQ, , HAIKU, SONNET] = QUICK_MODELS;
const SCRIPT = heardRight(debrief("d023"));

type Fetch = typeof globalThis.fetch;
type Body = Record<string, unknown> & { system?: unknown; messages: { content: unknown }[] };

interface Options {
  readonly rules?: string;
  readonly budgetUsd?: number;
}

/** One run as scripts/eval-quick.ts plays it, on a clock that only the waits move. */
async function check(answers: Fetch, model: QuickModel, { rules, budgetUsd = 1 }: Options = {}) {
  let at = 0;
  const sleep = async (ms: number) => {
    at += ms;
  };
  const now = () => at;
  const sent: { raw: string; body: Body; at: number }[] = [];
  const spy = (async (input, init) => {
    sent.push({ raw: String(init?.body), body: JSON.parse(String(init?.body)), at });
    return answers(input, init);
  }) as Fetch;
  const provider = quickProvider(model);
  const effort = model === HAIKU ? null : "low";
  const times: AnswerTime[] = [];
  const errors: string[] = [];
  const refused: RefusedAnswers = new Map();
  const patient = sitOutClaudeLimits(keepClaudeErrors(timeAnswers(spy, times, now), errors), sleep);
  const run = await runSmoke({
    provider,
    asked: { model, costUsd: (usage) => quickCostUsd(model, usage) },
    scripts: [SCRIPT],
    recap: false,
    apiKey: SCENARIO_API_KEY,
    fetchFor: (script) =>
      keepRefused(askModel(patient, { model, effort, rules: rules ?? null }), script, refused),
    budgetUsd,
    perCallUsd: 0.01,
    promptCache: quickCaches(model),
    pacer: createPacer({ now, sleep }),
    sleep,
    now,
    random: () => 0.5,
  });
  const report = quickReport([run], {
    before: { version: 1, createdAt: "", results: [] } as never,
    ownWords: new Set([SCRIPT.id]),
    createdAt: "2026-12-22T00:00:00.000Z",
    source: "test",
    effort,
    refused: [refused],
    errors,
    times,
    rehearsal: false,
  });
  return { sent, report, times, markdown: quickMarkdown(report, "Run B") };
}

const claude = (script: DebriefScript = SCRIPT) => perfectAnswers(script, "anthropic");
const score = (report: Awaited<ReturnType<typeof check>>["report"]) =>
  report.runs[0]?.results[0]?.score;

/** Answers with `first`, in order, then as the stand-in does. */
function startingWith(...first: (() => Response | Promise<Response>)[]): Fetch {
  const answers = claude();
  return (async (input, init) => (first.shift() ?? (() => answers(input, init)))()) as Fetch;
}

const failure = (
  status: number,
  type: string,
  { code, wait, message = "no" }: { code?: string; wait?: number; message?: string } = {},
) =>
  Response.json(
    { type: "error", error: { type, message, ...(code ? { details: { error_code: code } } : {}) } },
    { status, headers: wait === undefined ? {} : { "retry-after": String(wait) } },
  );

const message = (stop_reason: string, content: unknown[]) =>
  Response.json({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: SONNET,
    content,
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 7_000, output_tokens: 300 },
  });

describe("Haiku in the quick check", () => {
  it("gets the product's request, byte for byte", async () => {
    const { sent, report, markdown } = await check(claude(), HAIKU);
    const product: string[] = [];
    let at = 0;
    const sleep = async (ms: number) => {
      at += ms;
    };
    // The product's own extractor, given the same turns with its own defaults.
    const answers = claude();
    await runSmoke({
      provider: "anthropic",
      scripts: [SCRIPT],
      recap: false,
      apiKey: SCENARIO_API_KEY,
      fetchFor: () =>
        (async (input, init) => {
          product.push(String(init?.body));
          return answers(input, init);
        }) as Fetch,
      budgetUsd: 1,
      perCallUsd: 0.01,
      promptCache: false,
      pacer: createPacer({ now: () => at, sleep }),
    });
    expect(sent.map(({ raw }) => raw)).toEqual(product);
    expect(sent[0]?.body).toMatchObject({
      model: "claude-haiku-5-5",
      max_tokens: EXTRACTION_OUTPUT_TOKENS.anthropic.first,
      tool_choice: { type: "tool", name: "submit_proposals", disable_parallel_tool_use: true },
    });
    expect(sent[0]?.raw).not.toMatch(/cache_control|"thinking"|output_config|temperature/);
    expect(score(report)).toMatchObject({ right: 3, expected: 3 });
    expect(markdown).toContain(`on ${HAIKU}, asked as Earshot asks it`);
    expect(markdown).toContain("Earshot allows 4,096 on the first try.");
  });

  it("sends no caching in production either, or the request above isn't the product's", async () => {
    let raw = "";
    const extractor = createProposalExtractor({
      provider: "anthropic",
      fetch: (async (_input, init) => {
        raw = String(init?.body);
        return failure(400, "invalid_request_error");
      }) as Fetch,
    });
    const { biased } = SCRIPT.turns[0]?.heard ?? { biased: "" };
    await expect(
      extractor.extract({
        utterances: [{ text: biased } as never],
        callTime: SCRIPT.callTime,
        timeZone: SCRIPT.timeZone,
        apiKey: SCENARIO_API_KEY,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow();
    expect(raw).not.toContain("cache_control");
  });

  it("stops at a request Anthropic refuses, and says why, with no organization's id", async () => {
    const id = "3f2b8a10-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
    const why = `Too many parameters with union types in organization ${id}.`;
    const { sent, report, markdown } = await check(
      startingWith(() => failure(400, "invalid_request_error", { message: why })),
      HAIKU,
    );
    expect(sent).toHaveLength(1);
    expect(report).toMatchObject({ complete: false, costUsd: 0, answers: null });
    expect(markdown).toContain("**It didn't finish: provider_error:http_400.**");
    expect(markdown).toContain(
      "Anthropic said: `400 invalid_request_error: Too many parameters with union types in organization (id).`",
    );
  });
});

describe("Sonnet in the quick check", () => {
  it("gets a request it accepts, with the product's prompt and schema", async () => {
    const haiku = await check(claude(), HAIKU);
    const { sent, report, markdown } = await check(claude(), SONNET);
    const [asked] = sent;
    expect(asked?.body).toMatchObject({
      model: "claude-sonnet-5-6",
      max_tokens: 8_192,
      tool_choice: { type: "auto", disable_parallel_tool_use: true },
      output_config: { effort: "low" },
      tools: [{ name: "submit_proposals", cache_control: { type: "ephemeral" } }],
    });
    expect(asked?.raw).not.toContain('"strict"');
    // Each of these is a 400 on Sonnet 5.6.
    expect(asked?.raw).not.toMatch(/"thinking"|temperature|top_p|top_k|"nullable"|"oneOf"/);
    const plain = (body: Body | undefined) =>
      JSON.stringify([body?.system, body?.messages, body?.tools]).replaceAll(
        ',"cache_control":{"type":"ephemeral"}',
        "",
      );
    expect(plain(asked?.body)).toBe(plain(haiku.sent[0]?.body));
    expect(score(report)).toMatchObject({ right: 3, expected: 3 });
    expect(markdown).toContain(`on ${SONNET}, low effort`);
  });

  it("throws away a call that wasn't finished, asks again, and pays for both", async () => {
    const call = {
      type: "tool_use",
      id: "toolu_1",
      name: "submit_proposals",
      input: { proposals: [] },
    };
    for (const [reason, content] of [
      ["schema_enforcement_failed", [call]],
      ["max_tokens", [call]],
      ["end_turn", [{ type: "text", text: "Nothing to add." }]],
    ] as const) {
      const { sent, report, markdown } = await check(
        startingWith(() => message(reason, [...content])),
        SONNET,
      );
      expect(sent).toHaveLength(SCRIPT.turns.length + 1);
      expect(score(report)).toMatchObject({ right: 3, expected: 3 });
      expect(report.runs[0]?.results[0]?.turns[0]?.refused).toEqual([
        `${reason}: ${reason === "end_turn" ? "Nothing to add." : "no text"}`,
      ]);
      expect(markdown).toContain(`  - Claude made no usable call: \`${reason}: `);
      expect(report.usage.inputTokens).toBeGreaterThan(7_000);
    }
  });

  it("is priced by what Anthropic says it used, the cache included", () => {
    const usage = {
      inputTokens: 1_000_000,
      cachedInputTokens: 600_000,
      cacheWriteTokens: 300_000,
      outputTokens: 100_000,
      reasoningTokens: 0,
    };
    expect(quickCostUsd(SONNET, usage)).toBeCloseTo(0.2 + 0.06 + 0.75 + 1, 10);
    const one = { ...usage, inputTokens: 90_000, cachedInputTokens: 0, cacheWriteTokens: 40_000 };
    expect(quickCostUsd(HAIKU, one)).toBeCloseTo(0.005 + 0.005 + 0.05, 10);
    expect(SONNET_PRICE.model).toBe(SONNET);
  });

  it("stops when it has spent its budget", async () => {
    const { report, markdown } = await check(claude(), SONNET, { budgetUsd: 0.000_001 });
    expect(report).toMatchObject({ complete: false, requests: 1 });
    expect(markdown).toContain("**It didn't finish: budget.**");
  });
});

describe("Anthropic's limits", () => {
  it("sits out a 429 and a 529 as long as it's asked to, and longer each time when it isn't", async () => {
    const { sent, report, times } = await check(
      startingWith(
        () => failure(429, "rate_limit_error", { code: "ramp_limit_exceeded", wait: 40 }),
        () => failure(529, "overloaded_error"),
        () => failure(529, "overloaded_error"),
      ),
      HAIKU,
    );
    expect(sent.slice(0, 4).map(({ at }) => at / 1_000)).toEqual([0, 40, 50, 70]);
    expect(score(report)).toMatchObject({ right: 3 });
    expect(report.complete).toBe(true);
    // Only the answers are timed.
    expect(times).toHaveLength(SCRIPT.turns.length);
  });

  it("doesn't wait for a spend limit, or for an hour", async () => {
    for (const refusal of [
      { code: "enforced_spend_limit_reached", message: "spend" },
      { wait: 3_600, message: "hour" },
    ]) {
      const waits: number[] = [];
      let calls = 0;
      const patient = sitOutClaudeLimits(
        async () => {
          calls++;
          return failure(429, "rate_limit_error", refusal);
        },
        async (ms) => {
          waits.push(ms);
        },
      );
      expect((await patient("https://claude.test")).status).toBe(429);
      expect([calls, waits]).toEqual([1, []]);
    }
  });

  it("gives up on a provider that stays overloaded", async () => {
    const waits: number[] = [];
    const patient = sitOutClaudeLimits(
      async () => failure(529, "overloaded_error"),
      async (ms) => {
        waits.push(ms / 1_000);
      },
    );
    expect((await patient("https://claude.test")).status).toBe(529);
    expect(waits).toEqual([5, 10, 20, 40]);
  });
});

describe("the estimate for Claude", () => {
  const scripts = LIVE_SCRIPTS.map((id) => heardRight(debrief(id)));

  it("is cents for Haiku, and within the default budget for Sonnet at low effort", () => {
    const haiku = estimateQuick({ scripts, model: HAIKU, effort: null, repeat: 3 });
    expect(haiku).toMatchObject({ requests: 93, fitsFreeDay: null });
    expect(haiku.totalUsd).toBeLessThan(0.15);
    const sonnet = { scripts, model: SONNET, effort: "low" } as const;
    expect(estimateQuick(sonnet).totalUsd).toBeLessThan(0.5);
    expect(estimateQuick({ ...sonnet, repeat: 3 }).totalUsd).toBeLessThan(1);
    const longer = estimateQuick({ ...sonnet, rules: `${PRODUCT_RULES}${"x".repeat(5_000)}` });
    expect(longer.totalUsd).toBeGreaterThan(estimateQuick(sonnet).totalUsd);
  });
});

describe("other prompt rules", () => {
  const rules = parseRules(`Draft updates.\r\n${ASK_SENTENCE}\n\n1. Cost it at $& or $1.\n`, "x");

  it("knows the product's own rules, and the sentence it rewords for Groq", () => {
    expect(PRODUCT_RULES).toMatch(/^You draft CRM updates .*\n\nRules:\n1\. /);
    expect(PRODUCT_RULES).not.toContain("Call time:");
    expect(ASK_SENTENCE).toMatch(/^Call submit_proposals once, .*empty list\.$/);
    expect(parseRules(PRODUCT_RULES, "same")).toBe(PRODUCT_RULES);
  });

  it("replaces them on every model, and nothing else in the request", async () => {
    for (const model of [GROQ, HAIKU, SONNET] as const) {
      const answers = perfectAnswers(SCRIPT, quickProvider(model));
      const before = (await check(answers, model)).sent[0]?.raw ?? "";
      const after = (await check(answers, model, { rules })).sent[0]?.raw ?? "";
      const inJson = (text: string) => JSON.stringify(text).slice(1, -1);
      const asks = model === GROQ ? "Answer with every change" : "Call submit_proposals once";
      expect(before.split("Rules:\\n1. ")).toHaveLength(2);
      expect(after).toContain(inJson(`Draft updates.\n${asks}`));
      expect(after).toContain(inJson("1. Cost it at $& or $1.\n\nCall time: "));
      expect(after).not.toContain("You draft CRM updates");
      // Put the product's rules back, and it's the product's request again.
      const ask = /Draft updates\.\\n(.*?)\\n\\n1\. Cost/.exec(after)?.[1] ?? "";
      const own = inJson(PRODUCT_RULES).replace(inJson(ASK_SENTENCE), ask);
      const mine = inJson(rules).replace(inJson(ASK_SENTENCE), () => ask);
      expect(after.replace(mine, () => own)).toBe(before);
    }
  });

  it("refuses a file without that sentence, and a name that isn't a file's", () => {
    expect(() => parseRules("Draft updates.", "short")).toThrow(/rules\/short\.md must hold this/);
    expect(parseRulesName(" ")).toBeNull();
    expect(parseRulesName("short-quotes-2")).toBe("short-quotes-2");
    for (const name of ["../secret", "a/b", "README", "a.md", "-a", "a b"]) {
      expect(() => parseRulesName(name)).toThrow(/--rules is the name of a file/);
    }
    expect(() => readRules("no-such-set")).toThrow(
      /There's no packages\/evals\/rules\/no-such-set/,
    );
    expect(readRules("")).toBeNull();
  });

  it("can use every set in the folder", () => {
    for (const name of rulesNames()) expect(readRules(name)?.text).toContain(ASK_SENTENCE);
  });
});
