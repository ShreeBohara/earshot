// The memory reader eval (Phase 7 WP1; ADR 0057): the committed cassettes and fault labels are
// what the generator makes, each seeded fault is what its label says, the replay of v1 through
// @earshot/agent/memory passes the gate on both providers (every reference answer kept, the scorer
// at 200/200, every fault caught), and the gate bites when an answer is lost or a fault survives.
import { readFileSync } from "node:fs";
import { locateInText } from "@earshot/agent/memory/checks";
import type { Cassette } from "@earshot/agent/testing";
import { containsKeyShape, type LlmProvider } from "@earshot/core";
import { beforeAll, describe, expect, it } from "vitest";
import {
  MEMORY_LABELS_FILE,
  memoryCassetteUrl,
  readMemoryCassettes,
  readMemoryFixture,
  readMemoryLabels,
} from "../scripts/memory-io";
import { EVAL_PROVIDERS } from "../src/generate";
import { scoreAnswers } from "../src/memory";
import {
  candidateRow,
  faultCassetteName,
  generateMemoryCassettes,
  MEMORY_FAULT_KINDS,
  MEMORY_FAULT_RATE,
  type MemoryModelMetrics,
  memoryModelGateFailures,
  memoryModelMarkdown,
  memoryModelMetrics,
  oracleAnswer,
  preparedQuestion,
  replayMemoryModel,
  seedMemoryFaults,
  serializeMemoryLabels,
} from "../src/memory/model";
import { serializeCassetteFile } from "../src/understanding";

const fixture = readMemoryFixture();
const sources = [...fixture.sources.values()];
const labels = readMemoryLabels();
const files = readMemoryCassettes();

const questionOf = (id: string) => {
  const question = fixture.questions.get(id);
  if (!question) throw new Error(`no question ${id}`);
  return question;
};

describe("the memory cassettes", () => {
  it("are what scripts/gen-memory-cassettes.ts generates today, seeded faults included (run `pnpm --filter @earshot/evals memory:gen` after changing v1, the generator, or @earshot/agent's memory prompt, tool or request)", async () => {
    const seeded = seedMemoryFaults(fixture);
    expect(serializeMemoryLabels(seeded)).toBe(readFileSync(MEMORY_LABELS_FILE, "utf8"));
    const generated = await generateMemoryCassettes(fixture, seeded);
    for (const provider of EVAL_PROVIDERS) {
      expect(serializeCassetteFile(generated[provider]), provider).toBe(
        readFileSync(memoryCassetteUrl(provider), "utf8"),
      );
    }
  }, 120_000); // about a second here; CI's runners under turbo are far slower

  it("hold one cassette per question and per fault, on both providers, and no key", () => {
    for (const provider of EVAL_PROVIDERS) {
      const file = files[provider];
      expect(file?.source).toBe("hand-made");
      const names = Object.keys(file?.cassettes ?? {});
      expect(names).toHaveLength(fixture.questions.size + labels.faults.length);
      for (const id of fixture.questions.keys()) expect(names).toContain(id);
      for (const fault of labels.faults) {
        expect(names).toContain(faultCassetteName(fault.question, fault.fault));
      }
      expect(containsKeyShape(readFileSync(memoryCassetteUrl(provider), "utf8"))).toBe(false);
    }
  });

  it("answer with the oracle: the reference answer, citing its first support set in the prompt's labels", () => {
    for (const question of fixture.questions.values()) {
      const { prompt } = preparedQuestion(sources, question);
      const oracle = oracleAnswer(question, prompt.turns);
      expect(oracle.answer).toBe(question.expected.answer);
      const cited = oracle.citations.map(
        (citation) => prompt.turns.find((turn) => turn.label === citation.turn)?.source.id,
      );
      // In the prompt's order, which is time order; the fixture lists a set's sources in any.
      expect([...cited].sort()).toEqual(
        question.expected.answer === null ? [] : [...(question.expected.support[0] ?? [])].sort(),
      );
      // Every quote is its turn's own words.
      for (const citation of oracle.citations) {
        const turn = prompt.turns.find((item) => item.label === citation.turn);
        expect(turn && locateInText(citation.quote, turn.source.text)?.match).toBe("exact");
      }
    }
  });
});

describe("the seeded faults", () => {
  it("are the rate's share of the questions each fits, every kind present", () => {
    for (const kind of MEMORY_FAULT_KINDS) {
      const faults = labels.faults.filter((fault) => fault.fault === kind);
      expect(faults.length, kind).toBe(Math.round(MEMORY_FAULT_RATE * labels.eligible[kind]));
      expect(faults.length, kind).toBeGreaterThan(0);
      expect(new Set(faults.map((fault) => fault.question)).size).toBe(faults.length);
    }
  });

  it("are what their labels say", () => {
    for (const fault of labels.faults) {
      const question = questionOf(fault.question);
      const { prompt } = preparedQuestion(sources, question);
      const oracle = oracleAnswer(question, prompt.turns);
      const labelsShown = new Set(prompt.turns.map((turn) => turn.label));
      const where = `${fault.question}~${fault.fault}`;
      expect(question.expected.answer, where).not.toBeNull();
      expect(fault.caughtBy, where).toBe(fault.fault === "extra_citation" ? "scorer" : "checks");
      const cited = fault.citation === null ? null : fault.output.citations[fault.citation];
      switch (fault.fault) {
        case "invented_quote": {
          const turn = prompt.turns.find((item) => item.label === cited?.turn);
          expect(turn, where).toBeDefined();
          expect(locateInText(cited?.quote ?? "", turn?.source.text ?? ""), where).toBeNull();
          break;
        }
        case "unknown_turn":
          expect(labelsShown.has(cited?.turn ?? ""), where).toBe(false);
          expect(cited?.quote.length, where).toBeGreaterThan(0);
          break;
        case "changed_value":
          expect(fault.output.answer, where).not.toBe(oracle.answer);
          expect(fault.output.citations, where).toEqual(oracle.citations);
          break;
        case "no_citations":
          expect(fault.output, where).toEqual({ answer: oracle.answer, citations: [] });
          break;
        case "extra_citation": {
          const relevant = new Set(question.expected.support.flat());
          const turn = prompt.turns.find((item) => item.label === cited?.turn);
          expect(turn, where).toBeDefined();
          expect(relevant.has(turn?.source.id ?? ""), where).toBe(false);
          expect(locateInText(cited?.quote ?? "", turn?.source.text ?? "")?.match, where).toBe(
            "exact",
          );
          expect(fault.output.citations.filter((item) => item !== cited)).toEqual(oracle.citations);
          break;
        }
      }
    }
  });
});

describe("the memory reader eval, offline", () => {
  const metrics: Partial<Record<LlmProvider, MemoryModelMetrics>> = {};
  beforeAll(async () => {
    for (const provider of EVAL_PROVIDERS) {
      const file = files[provider];
      if (!file) throw new Error(`no ${provider} memory cassettes`);
      const { runs, faultRuns } = await replayMemoryModel(
        provider,
        fixture,
        file.cassettes,
        labels,
      );
      metrics[provider] = memoryModelMetrics(fixture, runs, faultRuns, labels);
    }
  }, 120_000);

  for (const provider of EVAL_PROVIDERS) {
    it(`${provider}: keeps every reference answer, scores 200/200, and catches every fault`, () => {
      const m = metrics[provider] as MemoryModelMetrics;
      expect(memoryModelGateFailures(provider, m)).toEqual([]);
      expect(m.oracleKept).toEqual({ n: 200, of: 200 });
      expect(m.score).toEqual({ correct: 200, total: 200, supportedKnown: 160, known: 160 });
      expect(m.faithful).toEqual({ n: 160, of: 160 });
      expect(m).toMatchObject({ answered: 160, abstained: 40, misses: 0, unplayed: 0 });
      expect(m.failed).toEqual({});
      // Answers computed from two quoted amounts pass as derived; the rest are found in a quote.
      expect(m.derived).toBeGreaterThan(0);
      expect(m.outcomes.answered).toBe(160 - m.derived);
      for (const kind of MEMORY_FAULT_KINDS) {
        const count = m.faults?.[kind];
        expect(count?.n, kind).toBe(count?.of);
      }
      expect(m.usage.costUsd).toBeGreaterThan(0);
    });
  }

  it("reports numbers, not the debriefs' words", () => {
    const markdown = memoryModelMarkdown(metrics, { title: "Memory eval", failures: {} });
    expect(markdown).toContain("| anthropic | 200/200 |");
    expect(markdown).toContain("Gate: passed.");
    for (const question of fixture.questions.values()) {
      const answer = question.expected.answer;
      if (answer && /[a-z]{4}/u.test(answer)) expect(markdown).not.toContain(answer);
    }
  });

  it("fails the gate when a reference answer is lost or a fault survives", async () => {
    const file = files.anthropic;
    if (!file) throw new Error("no anthropic memory cassettes");
    const fault = labels.faults.find((item) => item.fault === "no_citations");
    if (!fault) throw new Error("no no_citations fault");
    const faultName = faultCassetteName(fault.question, fault.fault);
    // The question's own cassette answers with the fault, and the fault's with the oracle.
    const swapped: Record<string, Cassette> = {
      ...file.cassettes,
      [fault.question]: file.cassettes[faultName] as Cassette,
      [faultName]: file.cassettes[fault.question] as Cassette,
    };
    const { runs, faultRuns } = await replayMemoryModel("anthropic", fixture, swapped, labels);
    const m = memoryModelMetrics(fixture, runs, faultRuns, labels);
    expect(m.lost).toEqual([fault.question]);
    expect(m.leaks).toEqual([faultName]);
    expect(m.score.correct).toBe(199);
    const failures = memoryModelGateFailures("anthropic", m);
    expect(failures.join("\n")).toContain(fault.question);
    expect(failures.join("\n")).toContain(faultName);
  });

  it("writes candidate rows the scorer takes: answers with their sources, abstentions as null", async () => {
    const file = files.groq;
    if (!file) throw new Error("no groq memory cassettes");
    const { runs } = await replayMemoryModel("groq", fixture, file.cassettes, null);
    const rows = runs.map((run) => candidateRow(run.question, run.result));
    expect(rows).toHaveLength(200);
    expect(scoreAnswers(fixture, rows).correct).toBe(200);
    for (const row of rows) {
      const expected = questionOf(row.questionId).expected;
      expect(row.answer === null).toBe(expected.answer === null);
      if (row.answer === null) expect(row.citations).toEqual([]);
    }
  });
});
