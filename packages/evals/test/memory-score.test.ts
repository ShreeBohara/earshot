import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readFixture, scoreAnswers } from "../src/memory";

const asOf = "2026-06-15T00:00:00.000001Z";
function source(id: string, accountId = "acct", recordedAt = asOf) {
  const sequence = ["city", "day", "both", "old", "other", "later"].indexOf(id) + 1;
  const sessionId = "00000000-0000-7000-8000-000000000000";
  const utteranceId = `00000000-0000-7000-8000-${String(sequence).padStart(12, "0")}`;
  return { id, accountId, recordedAt, utteranceId, sessionId, text: `Quote ${id}` };
}
const question = {
  id: "q",
  accountId: "acct",
  asOf,
  prompt: "Where and when?",
  expected: { answer: "Boston Friday", support: [["city", "day"], ["both"]] },
};
const raw = {
  version: 1,
  sources: [
    source("city"),
    source("day"),
    source("both"),
    source("old", "acct", "2026-06-14T00:00:00Z"),
    source("other", "other-acct"),
    source("later", "acct", "2026-06-15T00:00:00.000002Z"),
  ],
  questions: [question, { ...question, id: "unknown", expected: { answer: null, support: [] } }],
};
const fixture = readFixture(raw);
const abstain = { questionId: "unknown", answer: null, citations: [] };
function candidate(citations: string[], answer = " Boston  FRIDAY ") {
  return { questionId: "q", answer, citations };
}

describe("memory seed scoring", () => {
  it("validates the checked-in timeline and its evidence references", () => {
    const path = new URL("../memory/timeline.v1.json", import.meta.url);
    const seed = readFixture(JSON.parse(readFileSync(path, "utf8")));
    const questions = [...seed.questions.values()];
    expect(questions.some((q) => q.expected.answer === null)).toBe(true);
    expect(questions.some((q) => q.expected.support.some((set) => set.length > 1))).toBe(true);
  });
  it.each([[["city", "day"]], [["both"]], [["city", "both"]]])(
    "accepts sufficient current evidence %j",
    (citations) => {
      expect(scoreAnswers(fixture, [candidate(citations), abstain])).toMatchObject({
        correct: 2,
        supportedKnown: 1,
        total: 2,
        failures: [],
      });
    },
  );
  it.each([
    [["city"], "incomplete evidence"],
    [["both", "old"], "old: unsupported citation"],
    [["both", "other"], "other: different account"],
    [["both", "later"], "later: future source"],
    [["both", "imagined"], "imagined: unknown source"],
  ] as const)("rejects bad evidence %j", (citations, reason) => {
    const scored = scoreAnswers(fixture, [candidate([...citations]), abstain]);
    expect(scored.failures[0]?.reasons).toContain(reason);
    expect(scored.supportedKnown).toBe(0);
  });
  it("checks answer text independently of the evidence and abstention", () => {
    expect(
      scoreAnswers(fixture, [candidate(["both"], "Friday"), { ...abstain, citations: ["day"] }])
        .correct,
    ).toBe(0);
    expect(scoreAnswers(fixture, [{ ...abstain, answer: "Boston" }]).correct).toBe(0);
  });
  it("counts missing answers in the full denominator", () => {
    expect(scoreAnswers(fixture, [abstain])).toMatchObject({
      submitted: 1,
      total: 2,
      known: 1,
      supportedKnown: 0,
      correct: 1,
      failures: [{ questionId: "q", reasons: ["missing answer"] }],
    });
  });
  it("rejects invented or duplicate question IDs and malformed submissions", () => {
    for (const input of [
      [abstain, abstain],
      [{ ...abstain, questionId: "x" }],
      [candidate(["both", "both"])],
      [{ ...abstain, answer: 0 }],
      {},
    ]) {
      expect(() => scoreAnswers(fixture, input)).toThrow();
    }
  });
  it("rejects broken fixture references, dates and ground truth", () => {
    for (const bad of [
      { ...raw, sources: [...raw.sources, source("city")] },
      { ...raw, questions: [question, question] },
      { ...raw, sources: [...raw.sources, { ...source("city"), id: "alias" }] },
      {
        ...raw,
        questions: [
          { ...question, accountId: "misspelled", expected: { answer: null, support: [] } },
        ],
      },
      { ...raw, sources: [{ ...source("city"), utteranceId: "invalid" }, ...raw.sources.slice(1)] },
      ...["different", "2026-02-31T00:00:00Z", "2026-01-01T00:00:00", "Infinity"].map(
        (recordedAt) => ({
          ...raw,
          sources: [source("city", "acct", recordedAt), ...raw.sources.slice(1)],
        }),
      ),
      ...["other", "later", "absent"].map((id) => ({
        ...raw,
        questions: [{ ...question, expected: { answer: "answer", support: [[id]] } }],
      })),
      ...[
        { answer: null, support: [["city"]] },
        { answer: "answer", support: [[]] },
        { answer: "answer", support: [] },
      ].map((expected) => ({ ...raw, questions: [{ ...question, expected }] })),
      { ...raw, questions: [{ ...question, asOf: "forever" }] },
    ])
      expect(() => readFixture(bad)).toThrow();
  });
});

it("preserves the independent benchmark and its first scored submission", () => {
  const raw = readFileSync(new URL("../memory/independent.v1.json", import.meta.url));
  expect(createHash("sha256").update(raw).digest("hex")).toBe(
    "0991c91b02f263ab35c98a574e663a2108b0b4cddf04be0e07c60476713cbae8",
  );
  const corpus = readFixture(JSON.parse(raw.toString("utf8")));
  const baseline = JSON.parse(
    readFileSync(new URL("../memory/independent.v1.baseline.json", import.meta.url), "utf8"),
  );
  expect(scoreAnswers(corpus, baseline)).toMatchObject({
    submitted: 200,
    total: 200,
    correct: 40,
    known: 160,
    supportedKnown: 0,
  });
});
