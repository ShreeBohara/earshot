import { describe, expect, it } from "vitest";
import type { TimelineSource } from "../src/timeline";
import { answerStageLedger } from "../src/timeline/stage-ledger";

function rows(...turns: string[]): TimelineSource[] {
  return turns.map((text, i) => ({
    text,
    id: `e${i}`,
    accountId: "alder",
    sessionId: `s${i}`,
    utteranceId: `u${i}`,
    recordedAt: `2027-05-0${i + 1}T18:00:00Z`,
  }));
}

const prompt = "Which stage were we in immediately before returning to Design Review?";
const first = "We discussed pricing, and I put the account in Design Review.";
const next = "The buyers approved the drawings, so I put the deal in Purchase Review.";
const back = "The buyers requested a redraft, and I moved them back into Design Review.";

describe("pipeline return evidence", () => {
  it("links the last known state to its return across sessions", () => {
    expect(answerStageLedger(rows(first, next, back), prompt)).toEqual({
      answer: "Purchase Review",
      citations: ["e1", "e2"],
    });
    expect(
      answerStageLedger(rows(first, next, back), "Which stage did we move back into?"),
    ).toEqual({
      answer: "Design Review",
      citations: ["e1", "e2"],
    });
  });
  it("preserves an explicitly introduced custom stage as the source of a later return", () => {
    const history = rows(
      first,
      "We moved the deal into Security Hold because the board postponed sign-off.",
      "We moved the account into West Warehouse.",
      "We discussed another deal, and I moved the account into Loan Review.",
      back,
    );
    expect(answerStageLedger(history, prompt)).toEqual({
      answer: "Security Hold",
      citations: ["e1", "e4"],
    });
  });
  it("can ground both ends in one explicit transition", () => {
    expect(
      answerStageLedger(
        rows("I moved the deal from Legal Review back into Design Review."),
        prompt,
      ),
    ).toEqual({
      answer: "Legal Review",
      citations: ["e0"],
    });
  });
  it("abstains for a tentative move, a retraction, and a different destination", () => {
    for (const last of [
      "If approved, I moved them back into Design Review.",
      `${back} Scratch that.`,
      "I moved them back into North Yard.",
    ]) {
      expect(answerStageLedger(rows(first, next, last), prompt)?.answer).toBeNull();
    }
    expect(
      answerStageLedger(rows(first, next, back, "That was a mistake."), prompt)?.answer,
    ).toBeNull();
  });
  it("requires the named destination and a stage-valued question", () => {
    const history = rows(first, next, back);
    for (const question of [
      "Which stage were we in before returning to Procurement?",
      "Did we move back into the Design Review stage?",
    ])
      expect(answerStageLedger(history, question)?.answer).toBeNull();
  });
  it("requires a deal subject when another object could have moved", () => {
    expect(
      answerStageLedger(
        rows(first, next, "I sorted the tickets, and I moved them back into Design Review."),
        prompt,
      )?.answer,
    ).toBeNull();
  });
  it("uses an intervening stage correction and a subsequent confirmation", () => {
    const correction = "We were not in Purchase Review. The opportunity was in Credit Review.";
    const latest = "The opportunity remains in Legal Signoff.";
    for (const [update, stage] of [
      [correction, "Credit Review"],
      [latest, "Legal Signoff"],
    ] as const) {
      expect(answerStageLedger(rows(first, next, update, back), prompt)).toEqual({
        answer: stage,
        citations: ["e2", "e3"],
      });
    }
    expect(
      answerStageLedger(rows(first, next, "We were no longer in Purchase Review.", back), prompt)
        ?.answer,
    ).toBeNull();
  });
  it("distinguishes a sales booking from a separate person's movement", () => {
    const question =
      "What stage was the deal in immediately before it went back to Design Review? Name the stage.";
    expect(
      answerStageLedger(
        rows(
          first,
          next,
          "They scheduled June 6 for the site visit and I moved them back into Design Review.",
        ),
        question,
      ),
    ).toEqual({
      answer: "Purchase Review",
      citations: ["e1", "e2"],
    });
    expect(
      answerStageLedger(
        rows(
          first,
          next,
          "The trainees completed orientation, and I moved them back into Design Review.",
        ),
        question,
      )?.answer,
    ).toBeNull();
  });
  it("accepts a request for the stage that applied before the return", () => {
    expect(
      answerStageLedger(
        rows(
          "We put the deal in Lending Review.",
          "They accepted the draft, and I put the account in Credit Check.",
          "They booked May 6 for the site inspection and I moved them back into Lending Review.",
        ),
        "Which stage applied before the return to Lending Review?",
      ),
    ).toEqual({
      answer: "Credit Check",
      citations: ["e1", "e2"],
    });
  });
  it("abstains on actor, other-deal and calendar constraints", () => {
    const history = rows(first, next, back);
    for (const question of [
      "Which stage did Jordan move back into?",
      "Which stage did the Juniper renewal move back into?",
      "Which stage did we move back into on August 3?",
    ])
      expect(answerStageLedger(history, question)?.answer).toBeNull();
  });
  it("does not reinterpret a date question as a stage lookup", () => {
    expect(
      answerStageLedger(rows(first, next, back), "When did they move back into Design Review?"),
    ).toBeUndefined();
  });
});
