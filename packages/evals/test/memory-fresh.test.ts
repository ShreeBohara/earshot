import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readFixture, scoreAnswers } from "../src/memory";

// fresh.v2 is Phase 7's fresh account-memory benchmark, written blind to the reader under test.
// It is frozen once its independent review is done: its digest goes here, and from then on any
// edit to the file fails this test.
// TODO(freeze): set to the SHA-256 of fresh.v2.json's bytes when the benchmark is frozen.
const FRESH_V2_SHA256 = "TODO(freeze)";

const DAY_MS = 24 * 60 * 60 * 1000;
const file = (name: string) => readFileSync(new URL(`../memory/${name}`, import.meta.url));
const raw = file("fresh.v2.json");
const fresh = readFixture(JSON.parse(raw.toString("utf8")));
const sources = [...fresh.sources.values()];
const questions = [...fresh.questions.values()];
const categories: Record<string, string> = JSON.parse(
  file("fresh.v2.categories.json").toString("utf8"),
);

function byAccount<T extends { accountId: string }>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(row.accountId, [...(groups.get(row.accountId) ?? []), row]);
  return groups;
}

function tally(values: string[]) {
  const counts: Record<string, number> = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
}

function recordingIds(fixture: ReturnType<typeof readFixture>) {
  return [...fixture.sources.values()].flatMap((source) => [
    source.sessionId.toLowerCase(),
    source.utteranceId.toLowerCase(),
  ]);
}

describe("fresh.v2 memory benchmark", () => {
  it("has 20 accounts, each with 8 to 10 turns and 10 questions", () => {
    const turns = byAccount(sources);
    const asked = byAccount(questions);
    expect(turns.size).toBe(20);
    expect([...asked.keys()].sort()).toEqual([...turns.keys()].sort());
    for (const [account, rows] of turns) {
      expect(rows.length, account).toBeGreaterThanOrEqual(8);
      expect(rows.length, account).toBeLessThanOrEqual(10);
      expect(asked.get(account), account).toHaveLength(10);
    }
    expect(questions).toHaveLength(200);
  });

  it("puts every question in one category, in the planned mix", () => {
    expect(Object.keys(categories).sort()).toEqual(questions.map((q) => q.id).sort());
    expect(tally(Object.values(categories))).toEqual({
      extraction: 35,
      "multi-turn": 35,
      temporal: 40,
      "knowledge-update": 50,
      abstention: 40,
    });
    for (const question of questions) {
      const abstains = question.expected.answer === null;
      expect(categories[question.id] === "abstention", question.id).toBe(abstains);
    }
  });

  it("never reuses a session or utterance ID, within itself or from the v1 fixtures", () => {
    const ids = recordingIds(fresh);
    expect(new Set(ids).size).toBe(ids.length);
    for (const name of ["independent.v1.json", "timeline.v1.json"]) {
      const old = new Set(recordingIds(readFixture(JSON.parse(file(name).toString("utf8")))));
      expect(
        ids.filter((id) => old.has(id)),
        name,
      ).toEqual([]);
    }
  });

  it("keeps turns spoken-length, in UTC, over six to sixteen weeks per account", () => {
    for (const source of sources) {
      const words = source.text.split(/\s+/u).filter(Boolean).length;
      expect(words, source.id).toBeGreaterThanOrEqual(60);
      expect(words, source.id).toBeLessThanOrEqual(160);
      expect(source.recordedAt, source.id).toMatch(/Z$/u);
    }
    for (const [account, rows] of byAccount(sources)) {
      const times = rows.map((source) => Date.parse(source.recordedAt));
      const days = (Math.max(...times) - Math.min(...times)) / DAY_MS;
      expect(days, account).toBeGreaterThanOrEqual(42);
      expect(days, account).toBeLessThanOrEqual(112);
    }
  });

  it("accepts each reference answer with any one of its support sets", () => {
    const sets = Math.max(...questions.map((q) => q.expected.support.length));
    for (let choice = 0; choice < sets; choice++) {
      const answers = questions.map(({ id, expected: { answer, support } }) => ({
        questionId: id,
        answer,
        citations: support[Math.min(choice, support.length - 1)] ?? [],
      }));
      expect(scoreAnswers(fresh, answers)).toMatchObject({
        correct: 200,
        supportedKnown: 160,
        failures: [],
      });
    }
  });

  it.skipIf(FRESH_V2_SHA256 === "TODO(freeze)")("matches its frozen digest", () => {
    expect(createHash("sha256").update(raw).digest("hex")).toBe(FRESH_V2_SHA256);
  });
});
