import { describe, expect, it } from "vitest";
import { readFixture } from "../src/memory";
import { retrieve, scoreRetrieval } from "../src/memory/retrieval";

const cutoff = "2026-03-01T12:00:00.0002Z";
const prior = "2026-03-01T12:00:00.0001Z";
const sessionId = "e6885793-0643-4730-8f89-a1b4d07c4cf3";

function turn(n: number, text: string, recordedAt = prior, accountId = "alpha") {
  return {
    id: `turn-${n}`,
    accountId,
    sessionId,
    utteranceId: `e6885793-0643-4730-8f89-${String(n).padStart(12, "0")}`,
    recordedAt,
    text,
  };
}

describe("memory retrieval diagnostic", () => {
  it("filters by account and inclusive fractional cutoff, drops zero matches, and breaks ties by ID", () => {
    const sources = [
      turn(6, "review review review", "2026-03-01T12:00:00.00020001Z"),
      turn(5, "review review review", cutoff, "bravo"),
      turn(4, "unrelated"),
      turn(3, "review", "2026-03-01T12:00:00.00020Z"),
      turn(2, "review"),
      turn(1, "even older", "2026-03-01T11:59:59Z"),
    ];
    const expected = { lexical: ["turn-2", "turn-3"], newest: ["turn-3", "turn-4", "turn-2"] };
    expect(retrieve(sources, "alpha", cutoff, "REVIEW?")).toEqual(expected);
    expect(retrieve([...sources].reverse(), "alpha", cutoff, "REVIEW?")).toEqual(expected);
    expect(retrieve(sources, "alpha", cutoff, "missing").lexical).toEqual([]);
  });

  it("counts only full alternatives, with answerable questions as each denominator", () => {
    const question = (id: string, prompt: string, support: string[][]) => ({
      id,
      prompt,
      accountId: "alpha",
      asOf: cutoff,
      expected: { answer: support.length ? "sample" : null, support },
    });
    const fixture = readFixture({
      version: 1,
      sources: [
        turn(1, "contract"),
        turn(2, "shipment"),
        turn(3, "another matter", cutoff),
        turn(4, "general progress", cutoff),
        turn(5, "later update", cutoff),
      ],
      questions: [
        question("complete-only-at-three", "contract shipment", [["turn-1", "turn-2"]]),
        question("incomplete-at-three", "contract", [["turn-1", "turn-2"]]),
        question("second-alternative-at-one", "shipment", [["turn-1"], ["turn-2"]]),
        question("recency-only", "unmatched", [["turn-4"]]),
        question("abstention", "shipment", []),
      ],
    });
    expect(scoreRetrieval(fixture)).toEqual({
      answerable: 4,
      lexicalTop1: 1,
      lexicalTop3: 2,
      newestTop3: 1,
    });
  });
});
