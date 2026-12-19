// The memory reader's live run (Phase 7 WP1; ADR 0057), at $0 and with no network: the estimate
// prices v1 with no key; the plan refuses, before it reads the environment, a budget over the cap
// or under the estimate, then needs the flag and every chosen provider's key; the run is the
// reader's own path, driven here by the synthetic cassettes, and stops before a question that
// would pass the budget, waits a short Retry-After and stops on a long one, stops on a rejected
// key, resumes from a recording, paces requests, and reports numbers and fixed codes only.
import { MEMORY_MAX_OUTPUT_TOKENS } from "@earshot/agent/memory";
import { type Cassette, createCassetteFetch } from "@earshot/agent/testing";
import type { LlmProvider } from "@earshot/core";
import { describe, expect, it } from "vitest";
import { readMemoryCassettes, readMemoryFixture } from "../scripts/memory-io";
import {
  estimateMemoryLive,
  MEMORY_LIVE_DEFAULT_BUDGET_USD,
  MEMORY_LIVE_FLAG,
  MEMORY_LIVE_KEYS,
  MEMORY_LIVE_MAX_BUDGET_USD,
  type MemoryLiveAnswer,
  type MemoryLivePlan,
  memoryEstimateMarkdown,
  memoryLiveMarkdown,
  planMemoryLive,
  runMemoryLive,
} from "../src/memory/model";

const fixture = readMemoryFixture();
const synthetic = readMemoryCassettes();
const PROVIDERS: LlmProvider[] = ["anthropic", "groq"];
// Key-shaped canaries, built at run time: neither may show up in anything the run reports.
const CANARY: Record<LlmProvider, string> = {
  anthropic: ["sk", "ant", "api03", "w".repeat(40)].join("-"),
  groq: `gsk_${"W".repeat(40)}`,
};
const LIVE_ENV = {
  [MEMORY_LIVE_FLAG]: "1",
  [MEMORY_LIVE_KEYS.anthropic]: CANARY.anthropic,
  [MEMORY_LIVE_KEYS.groq]: CANARY.groq,
};

/** An environment that records every variable read from it. */
function watchedEnv(values: Record<string, string>) {
  const read: string[] = [];
  const env = new Proxy(values, {
    get(target, name) {
      if (typeof name === "string") read.push(name);
      return typeof name === "string" ? target[name] : undefined;
    },
  }) as Readonly<Record<string, string | undefined>>;
  return { env, read };
}

const okPlan = (plan: MemoryLivePlan) => {
  if (!plan.ok) throw new Error(`expected the plan to pass: ${plan.refusal}`);
  return plan;
};

const cassetteOf = (provider: LlmProvider, question: string): Cassette => {
  const cassette = synthetic[provider]?.cassettes[question];
  if (!cassette) throw new Error(`no ${provider} cassette for ${question}`);
  return cassette;
};

/** The synthetic cassette's fetch for a question: what a live provider would answer, at $0. */
const cassetteFetch = (provider: LlmProvider, question: string) =>
  createCassetteFetch(cassetteOf(provider, question)) as unknown as typeof globalThis.fetch;

/** A fake clock whose sleeps move it on, so pacing and waits cost no time. */
function fakeClock() {
  let at = 1_000_000;
  const sleeps: number[] = [];
  return {
    now: () => at,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      at += ms;
    },
    sleeps,
  };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

describe("the memory reader's live run: the estimate", () => {
  it("prices v1 on both providers, with no key, within the default budget", () => {
    const estimates = PROVIDERS.map((provider) => estimateMemoryLive(provider, fixture));
    for (const estimate of estimates) {
      expect(estimate.questions).toBe(200);
      expect(estimate.inputTokens).toBeGreaterThan(200 * 1_000);
      expect(estimate.usd).toBeGreaterThan(0);
      // The worst case covers both attempts; the ceiling, both at the output limit, is higher.
      expect(estimate.ceilingUsd).toBeGreaterThan(estimate.usd);
      expect(Object.keys(estimate.perQuestion)).toHaveLength(200);
    }
    const total = estimates.reduce((sum, estimate) => sum + estimate.usd, 0);
    expect(total).toBeLessThan(MEMORY_LIVE_DEFAULT_BUDGET_USD);
    // Groq's reasoning makes its output dearer in tokens.
    expect(estimates[1]?.outputTokens).toBeGreaterThan(estimates[0]?.outputTokens ?? 0);
    const markdown = memoryEstimateMarkdown(estimates, "independent.v1.json");
    expect(markdown).toContain("| anthropic/claude-haiku-5-5 | 200 |");
    expect(markdown).toContain("no key, no network");
  });

  it("prices only the questions a recording doesn't hold yet", () => {
    const recorded = new Set([...fixture.questions.keys()].slice(0, 150));
    const rest = estimateMemoryLive("groq", fixture, recorded);
    const all = estimateMemoryLive("groq", fixture);
    expect(rest.questions).toBe(50);
    expect(rest.usd).toBeLessThan(all.usd);
  });
});

describe("the memory reader's live run: the plan", () => {
  it("refuses a budget over the cap, not positive, or under the estimate, before it reads the environment", () => {
    for (const budgetUsd of [MEMORY_LIVE_MAX_BUDGET_USD + 0.01, 0, -1, Number.NaN, 0.001]) {
      const { env, read } = watchedEnv(LIVE_ENV);
      const plan = planMemoryLive({ providers: PROVIDERS, fixture, budgetUsd, env });
      expect(plan.ok).toBe(false);
      expect(read).toEqual([]);
    }
  });

  it("is off without the flag, naming what it needs, and reads no key", () => {
    const { env, read } = watchedEnv({
      [MEMORY_LIVE_KEYS.anthropic]: CANARY.anthropic,
      [MEMORY_LIVE_KEYS.groq]: CANARY.groq,
    });
    const plan = planMemoryLive({ providers: PROVIDERS, fixture, budgetUsd: 1, env });
    expect(plan.ok).toBe(false);
    if (plan.ok) return;
    expect(plan.refusal).toContain(`${MEMORY_LIVE_FLAG}=1`);
    expect(plan.refusal).toContain("EVAL_ANTHROPIC_KEY");
    expect(plan.refusal).toContain("EVAL_GROQ_KEY");
    expect(read).toEqual([MEMORY_LIVE_FLAG]);
  });

  it("needs every chosen provider's key, and never repeats the one it has", () => {
    const env = { [MEMORY_LIVE_FLAG]: "1", [MEMORY_LIVE_KEYS.anthropic]: CANARY.anthropic };
    const plan = planMemoryLive({ providers: PROVIDERS, fixture, budgetUsd: 1, env });
    expect(plan.ok).toBe(false);
    if (plan.ok) return;
    expect(plan.refusal).toBe("EVAL_GROQ_KEY isn't set.");
    expect(planMemoryLive({ providers: ["anthropic"], fixture, budgetUsd: 1, env }).ok).toBe(true);
  });

  it("refuses with no provider chosen", () => {
    expect(planMemoryLive({ providers: [], fixture, budgetUsd: 1, env: LIVE_ENV }).ok).toBe(false);
  });
});

describe("the memory reader's live run: the run, on cassettes", () => {
  it("asks every question through the reader, scores it, and reports numbers only", async () => {
    const plan = okPlan(
      planMemoryLive({ providers: PROVIDERS, fixture, budgetUsd: 1, env: LIVE_ENV }),
    );
    const clock = fakeClock();
    const answers: MemoryLiveAnswer[] = [];
    const report = await runMemoryLive(plan, {
      fetchFor: cassetteFetch,
      now: clock.now,
      sleep: clock.sleep,
      onAnswer: (answer) => {
        answers.push(answer);
      },
    });
    expect(report.stopped).toBeNull();
    expect(report.providers.map((item) => item.provider)).toEqual(PROVIDERS);
    for (const item of report.providers) {
      expect(item).toMatchObject({ asked: 200, replayed: 0, answered: 160, abstained: 40 });
      expect(item.score).toEqual({ correct: 200, total: 200, supportedKnown: 160, known: 160 });
      expect(item.failed).toEqual({});
      expect(item.rows).toHaveLength(200);
      expect(item.costUsd).toBeGreaterThan(0);
    }
    expect(answers).toHaveLength(400);
    expect(answers.every((answer) => answer.keep)).toBe(true);
    expect(report.spentUsd).toBeLessThanOrEqual(report.estimateUsd);
    // Groq is paced (15 s between starts by default); Anthropic isn't.
    expect(clock.sleeps.length).toBe(199);
    expect(clock.sleeps.every((ms) => ms === 15_000)).toBe(true);
    const markdown = memoryLiveMarkdown(report, "independent.v1.json");
    const printed = `${markdown}\n${JSON.stringify({ ...report, providers: report.providers.map(({ rows: _rows, ...rest }) => rest) })}`;
    for (const key of Object.values(CANARY)) expect(printed).not.toContain(key);
    for (const question of fixture.questions.values()) {
      const answer = question.expected.answer;
      if (answer && /[a-z]{4}/u.test(answer)) expect(markdown).not.toContain(answer);
    }
  });

  it("stops before a question whose ceiling would pass the budget", async () => {
    const plan = okPlan(
      planMemoryLive({ providers: ["anthropic"], fixture, budgetUsd: 1, env: LIVE_ENV }),
    );
    const report = await runMemoryLive({ ...plan, budgetUsd: 0.01 }, { fetchFor: cassetteFetch });
    const [anthropic] = report.providers;
    expect(report.stopped).toContain("Stopped before anthropic's question");
    expect(anthropic?.asked).toBeGreaterThan(0);
    expect(anthropic?.asked).toBeLessThan(200);
    expect(report.spentUsd).toBeLessThanOrEqual(0.01);
    // Questions not asked are missing from the candidate rows, which the scorer counts as such.
    expect(anthropic?.rows).toHaveLength(anthropic?.asked ?? -1);
    expect(anthropic?.score.total).toBe(200);
  });

  it("holds the budget when every answer runs to the output limit", async () => {
    const plan = okPlan(
      planMemoryLive({ providers: ["anthropic"], fixture, budgetUsd: 1, env: LIVE_ENV }),
    );
    // A model far wordier than the oracle: each call bills the whole output limit.
    const verbose =
      (provider: LlmProvider, question: string): typeof globalThis.fetch =>
      async (input, init) => {
        const response = await cassetteFetch(provider, question)(input, init);
        const body = (await response.json()) as { usage: Record<string, number> };
        body.usage.output_tokens = MEMORY_MAX_OUTPUT_TOKENS[provider];
        return json(response.status, body);
      };
    for (const budgetUsd of [0.004, 0.0123, 0.0171, 0.0258, 0.0333]) {
      const report = await runMemoryLive({ ...plan, budgetUsd }, { fetchFor: verbose });
      expect(report.stopped).toContain("its ceiling");
      expect(report.providers[0]?.asked).toBeGreaterThan(0);
      expect(report.spentUsd).toBeLessThanOrEqual(budgetUsd);
    }
  });

  it("waits a short Retry-After and asks again; stops on a long one, keeping nothing of it", async () => {
    const plan = okPlan(
      planMemoryLive({ providers: ["groq"], fixture, budgetUsd: 1, env: LIVE_ENV }),
    );
    const ids = [...fixture.questions.keys()];
    const limited = new Map<string, number>([
      [ids[0] as string, 1],
      [ids[2] as string, 99],
    ]);
    const clock = fakeClock();
    const answers: MemoryLiveAnswer[] = [];
    const rateLimited = (wait: string) =>
      json(
        429,
        { error: { message: "Rate limit reached", type: "tokens" } },
        { "retry-after": wait },
      );
    const report = await runMemoryLive(plan, {
      paceMs: 0,
      now: clock.now,
      sleep: clock.sleep,
      fetchFor: (provider, question) => {
        const left = limited.get(question) ?? 0;
        if (left > 0) {
          limited.set(question, left - 1);
          return (async () =>
            rateLimited(question === ids[0] ? "2" : "86400")) as unknown as typeof fetch;
        }
        return cassetteFetch(provider, question);
      },
      onAnswer: (answer) => {
        answers.push(answer);
      },
    });
    expect(clock.sleeps).toEqual([2_000]);
    expect(answers[0]).toMatchObject({ question: ids[0], keep: true });
    expect(answers[0]?.result.answer).not.toBeNull();
    expect(answers[1]).toMatchObject({ question: ids[1], keep: true });
    expect(answers[2]).toMatchObject({ question: ids[2], keep: false });
    expect(answers[2]?.result.failure?.code).toBe("rate_limited");
    expect(answers).toHaveLength(3);
    expect(report.stopped).toContain("groq is rate limited");
    expect(report.stopped).toContain("resume");
    expect(report.providers[0]?.rows.map((row) => row.questionId)).toEqual([ids[0], ids[1]]);
  });

  it("stops at once when the provider rejects the key", async () => {
    const plan = okPlan(
      planMemoryLive({ providers: ["anthropic"], fixture, budgetUsd: 1, env: LIVE_ENV }),
    );
    let calls = 0;
    const report = await runMemoryLive(plan, {
      fetchFor: () =>
        (async () => {
          calls++;
          return json(401, {
            type: "error",
            error: { type: "authentication_error", message: "invalid x-api-key" },
          });
        }) as unknown as typeof fetch,
    });
    expect(calls).toBe(1);
    expect(report.stopped).toContain("anthropic rejected the key");
    expect(report.providers[0]).toMatchObject({ asked: 1, rows: [] });
  });

  it("resumes: replays the questions a recording holds at $0, and asks only the rest", async () => {
    const ids = [...fixture.questions.keys()];
    const recorded = Object.fromEntries(
      ids.slice(0, 190).map((id) => [id, cassetteOf("anthropic", id)]),
    );
    const plan = okPlan(
      planMemoryLive({
        providers: ["anthropic"],
        fixture,
        budgetUsd: 1,
        env: LIVE_ENV,
        recorded: { anthropic: new Set(Object.keys(recorded)) },
      }),
    );
    expect(plan.estimates[0]?.questions).toBe(10);
    const asked: string[] = [];
    const report = await runMemoryLive(plan, {
      recorded: { anthropic: recorded },
      fetchFor: (provider, question) => {
        asked.push(question);
        return cassetteFetch(provider, question);
      },
    });
    expect(asked).toEqual(ids.slice(190));
    expect(report.providers[0]).toMatchObject({ asked: 10, replayed: 190 });
    expect(report.providers[0]?.score.correct).toBe(200);
  });
});
