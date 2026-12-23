import { companies } from "@earshot/demo-crm";
import { priceLlm, priceStt } from "@earshot/voice/prices";
import { describe, expect, it } from "vitest";
import {
  ANTHROPIC_LIVE_PAIR,
  DEBRIEFS,
  estimateGroqDay,
  estimateLiveSpend,
  estimateWitnessDay,
  GROQ_FREE_PLAN,
  LIVE_ESTIMATE,
  LIVE_PAIRS,
  LIVE_SCRIPTS,
  llmGapMs,
  parseBudget,
  parseLiveScripts,
  parsePairs,
  SCRIPT_SETS,
  scriptAccount,
  streamDelayMs,
  TUNED_SCRIPTS,
} from "../src";

describe("parsePairs", () => {
  it("defaults to Deepgram with Groq, and reads provider:model pairs with slashes in models", () => {
    expect(parsePairs(undefined)).toEqual(LIVE_PAIRS);
    expect(parsePairs("  ")).toEqual(LIVE_PAIRS);
    expect(LIVE_PAIRS.map((pair) => `${pair.stt.model} ${pair.llm.model}`)).toEqual([
      "nova-3 openai/gpt-oss-120b",
    ]);
    expect(parsePairs("deepgram:nova-3+anthropic:claude-haiku-5-5")).toEqual([ANTHROPIC_LIVE_PAIR]);
    expect(parsePairs("assemblyai:universal-streaming-english+groq:openai/gpt-oss-120b")).toEqual([
      {
        stt: { provider: "assemblyai", model: "universal-streaming-english" },
        llm: { provider: "groq", model: "openai/gpt-oss-120b" },
      },
    ]);
    expect(() => parsePairs("assemblyai+groq:x")).toThrow(/provider:model/);
    expect(() => parsePairs("a:b")).toThrow(/stt\+llm/);
    expect(() => parsePairs("a:b+c:d+e:f")).toThrow(/stt\+llm/);
  });
});

describe("estimateLiveSpend", () => {
  it("prices every fixture on every pair from the price table, plus the margin", () => {
    const fixtures = [
      { script: "d001", durationMs: 24_000, turns: 4 },
      { script: "d002", durationMs: 30_000, turns: 5 },
    ];
    const [pair] = LIVE_PAIRS;
    if (!pair) throw new Error("no pairs");
    const estimate = estimateLiveSpend(fixtures, [pair]);
    let expected = 0;
    for (const fixture of fixtures) {
      const stt = priceStt({
        ...pair.stt,
        audioMs: fixture.durationMs,
        socketMs: fixture.durationMs + LIVE_ESTIMATE.socketTailMs,
      });
      const llm = priceLlm({
        ...pair.llm,
        inputTokens:
          LIVE_ESTIMATE.inputTokensPerTurn * fixture.turns + LIVE_ESTIMATE.recapInputTokens,
        outputTokens:
          LIVE_ESTIMATE.outputTokensPerTurn * fixture.turns + LIVE_ESTIMATE.recapOutputTokens,
      });
      if (!stt.ok || !llm.ok) throw new Error("unpriced");
      expected += stt.costUsd + llm.costUsd;
    }
    expect(estimate.totalUsd).toBeCloseTo(expected * LIVE_ESTIMATE.safetyFactor, 5);
    expect(estimate.pairs[0]?.totalUsd).toBe(estimate.totalUsd);
    // All 30 scripts on both pairs stay under the default $1 budget's order, with the margin.
    const all = estimateLiveSpend(
      Array.from({ length: 30 }, (_, n) => ({ script: `d${n}`, durationMs: 26_000, turns: 4 })),
      [...LIVE_PAIRS, ANTHROPIC_LIVE_PAIR],
    );
    expect(all.totalUsd).toBeGreaterThan(0.1);
    expect(all.totalUsd).toBeLessThan(5);
  });

  it("adds the second witness when it listens: never less than the bill, however long each turn is", () => {
    const fixtures = [
      { script: "d001", durationMs: 24_000, turns: 4 },
      { script: "d002", durationMs: 60_000, turns: 4 },
    ];
    const off = estimateLiveSpend(fixtures, LIVE_PAIRS);
    const on = estimateLiveSpend(fixtures, LIVE_PAIRS, { witness: true });
    // One turn as long as its script, and Groq's 10 s minimum for the other three.
    const seconds = 24 + 3 * 10 + (60 + 3 * 10);
    const usd = ((seconds * 0.04) / 3_600) * LIVE_ESTIMATE.safetyFactor;
    expect(off.pairs[0]?.witnessUsd).toBe(0);
    expect(on.pairs[0]?.witnessUsd).toBeCloseTo(usd, 5);
    expect(on.totalUsd - off.totalUsd).toBeCloseTo(usd, 5);
    expect(estimateWitnessDay(fixtures, LIVE_PAIRS)).toEqual({
      requests: 8,
      audioSeconds: seconds,
      fits: true,
    });
    const many = Array.from({ length: 13 }, () => fixtures).flat();
    expect(estimateWitnessDay(many, LIVE_PAIRS)).toMatchObject({ requests: 104, fits: false });
  });

  it("refuses a model the price table doesn't know", () => {
    expect(() =>
      estimateLiveSpend(
        [{ script: "d001", durationMs: 1_000, turns: 1 }],
        [{ stt: { provider: "nope", model: "x" }, llm: { provider: "groq", model: "x" } }],
      ),
    ).toThrow(/no price for nope\/x/);
  });
});

describe("scriptAccount", () => {
  it("names the account a script assumes is open, whichever record it gives", () => {
    const named = (id: string) => scriptAccount({ focusEntityId: id });
    expect(named("co_054")).toBe("Coastal Power Systems");
    const [company] = companies;
    if (!company) throw new Error("no companies");
    expect(named(company.id)).toBe(company.name);
    for (const id of ["ct_001", "deal_001"]) {
      expect(companies.map((row) => row.name)).toContain(named(id));
    }
    expect(scriptAccount({})).toBeNull();
  });

  it("names one for each script of the default run, and no two accounts share a name", () => {
    for (const id of LIVE_SCRIPTS) {
      expect(scriptAccount(DEBRIEFS.find((script) => script.id === id) ?? {}), id).not.toBeNull();
    }
    expect(new Set(companies.map((row) => row.name)).size).toBe(companies.length);
  });
});

describe("the default run on Groq's free plan", () => {
  const fixtures = (ids: readonly string[]) =>
    DEBRIEFS.filter((script) => ids.includes(script.id)).map((script) => ({
      script: script.id,
      durationMs: 26_000,
      turns: script.turns.length,
    }));

  it("fits in a day, and all 30 scripts don't", () => {
    expect(parseLiveScripts(undefined)).toEqual(LIVE_SCRIPTS);
    expect(parseLiveScripts(" d021, d023 ,")).toEqual(["d021", "d023"]);
    const run = fixtures(LIVE_SCRIPTS);
    expect(run).toHaveLength(LIVE_SCRIPTS.length);
    const day = estimateGroqDay(run, LIVE_PAIRS);
    expect(day.fits).toBe(true);
    expect(day.requests).toBe(run.reduce((sum, { turns }) => sum + turns + 1, 0));
    const every = fixtures(DEBRIEFS.map((script) => script.id));
    expect(estimateGroqDay(every, LIVE_PAIRS).fits).toBe(false);
    expect(estimateGroqDay(run, [ANTHROPIC_LIVE_PAIR]).requests).toBe(0);
  });

  it("knows that Earshot was tuned on every script it plays by default", () => {
    expect(TUNED_SCRIPTS).toEqual(expect.arrayContaining([...LIVE_SCRIPTS]));
  });

  it("splits the scripts nobody has used in two, by their place alone", () => {
    const { next, holdout } = SCRIPT_SETS;
    expect([next.length, holdout.length]).toEqual([7, 7]);
    // Every other one, whatever is in them.
    const unused = [...next, ...holdout].sort();
    expect(unused.filter((_, place) => place % 2 === 0)).toEqual(next);
    // `next` has been tuned on since. With `holdout`, they're all 30 written by hand, each once.
    const all = DEBRIEFS.map((script) => script.id).sort();
    expect(TUNED_SCRIPTS).toEqual(expect.arrayContaining([...next]));
    expect([...TUNED_SCRIPTS, ...holdout].sort()).toEqual(all);
    expect(parseLiveScripts("next")).toEqual(next);
    expect(parseLiveScripts(" holdout ")).toEqual(holdout);
    expect(parseLiveScripts("d001,next")).toEqual(["d001", ...next]);
    expect(parseLiveScripts("toString")).toEqual(["toString"]);
  });

  it("plays every kind of suggestion but a meeting", () => {
    const kinds = DEBRIEFS.filter((script) => LIVE_SCRIPTS.includes(script.id))
      .flatMap((script) => script.turns)
      .flatMap((turn) => turn.expect.map((proposal) => proposal.type));
    expect([...new Set(kinds)].sort()).toEqual([
      "commitment",
      "contact",
      "deal_update",
      "note",
      "task",
    ]);
  });

  it("leaves room for a minute's tokens between calls", () => {
    const [groq] = LIVE_PAIRS;
    if (!groq) throw new Error("no pairs");
    const gap = llmGapMs(groq, undefined);
    const perTurn = LIVE_ESTIMATE.inputTokensPerTurn + 3_072;
    expect((perTurn * 60_000) / gap).toBeLessThanOrEqual(GROQ_FREE_PLAN.tokensPerMinute);
    expect(gap).toBe(54_000);
    expect(llmGapMs(groq, "250000")).toBe(2_000);
    expect(llmGapMs(ANTHROPIC_LIVE_PAIR, undefined)).toBe(0);
    expect(() => llmGapMs(groq, "lots")).toThrow(/EVAL_LIVE_GROQ_TPM/);
  });
});

describe("parseBudget", () => {
  it("takes a positive dollar amount and nothing else", () => {
    expect(parseBudget("1.5")).toBe(1.5);
    for (const bad of [undefined, "", " ", "0", "-1", "lots", "NaN", "Infinity"]) {
      expect(() => parseBudget(bad)).toThrow(/EVAL_LIVE_BUDGET_USD/);
    }
  });
});

describe("streamDelayMs", () => {
  it("allows 5 new streams in any minute, then waits for the oldest to age out", () => {
    expect(streamDelayMs([], 0)).toBe(0);
    expect(streamDelayMs([0, 1_000, 2_000, 3_000], 4_000)).toBe(0);
    expect(streamDelayMs([0, 1_000, 2_000, 3_000, 4_000], 5_000)).toBe(55_000);
    expect(streamDelayMs([0, 1_000, 2_000, 3_000, 4_000], 60_000)).toBe(0);
    // Order doesn't matter, and streams older than a minute don't count.
    expect(streamDelayMs([4_000, 0, 3_000, 1_000, 2_000, -90_000], 30_000)).toBe(30_000);
    expect(streamDelayMs([10, 20, 30, 40, 50, 60], 100)).toBe(60_000 - 100 + 20);
  });
});
