import { describe, expect, it } from "vitest";
import { answerTimeline, type TimelineSource, timelineAt } from "../src/timeline";

function line(id: string, day: number, text: string, accountId = "elm"): TimelineSource {
  return {
    id,
    accountId,
    sessionId: "conversation",
    utteranceId: id,
    recordedAt: `2026-08-${String(day).padStart(2, "0")}T12:00:00Z`,
    text,
  };
}
const sources = [
  line("birch", 4, "The stage is qualification."),
  line("ash", 5, "The deal moved to proposal."),
  line("fir", 6, "If the deal moved to negotiation we'd celebrate."),
  line("oak", 7, "They approved a budget of 46,000 dollars."),
  line("lime", 8, "The kickoff is scheduled for August 24, 2026."),
  line("iris", 9, "The kickoff is now August 27, 2026."),
  line("reed", 10, "The checklist is due August 12, 2026."),
  line("fern", 14, "We sent the checklist yesterday."),
  line("pine", 14, "The deal moved to negotiation.", "other"),
];
const ask = (prompt: string, asOf = "2026-08-15T00:00:00Z") =>
  answerTimeline(sources, { accountId: "elm", asOf, prompt });
describe("account timeline", () => {
  it("orders UTC instants without losing submillisecond precision and rejects invalid days", () => {
    const times = ["00.120001Z", "00.119999Z", "00.120Z", "00.12Z"];
    const rows = times.map((time, id) => ({
      ...line(String(id), 4, "a"),
      recordedAt: `2026-08-04T12:00:${time}`,
    }));
    rows.push({ ...line("bad", 4, "b"), recordedAt: "2026-02-30T00:00:00Z" });
    expect(timelineAt(rows, "elm", "2026-08-04T12:00:00.12000Z").map((x) => x.id)).toEqual([
      "1",
      "2",
      "3",
    ]);
    expect(timelineAt(rows, "elm", "invalid")).toEqual([]);
  });
  it("grounds the stage at the cutoff and ignores conditional transitions and other accounts", () => {
    expect(ask("What stage is the deal in?")).toEqual({ answer: "proposal", citations: ["ash"] });
    expect(ask("What was the stage?", "2026-08-04T12:00:00Z")).toEqual({
      answer: "qualification",
      citations: ["birch"],
    });
  });
  it("keeps approved budget evidence", () =>
    expect(ask("What budget was approved?").citations).toEqual(["oak"]));
  it("cites both dated observations for a revised kickoff", () => {
    expect(ask("How did kickoff change?")).toEqual({
      answer: "Kickoff moved from 2026-08-24 to 2026-08-27.",
      citations: ["lime", "iris"],
    });
  });
  it("compares matching commitments using each utterance's calendar", () => {
    expect(ask("Was the checklist late?")).toEqual({
      answer: "Due 2026-08-12, delivered 2026-08-13 (1 day late).",
      citations: ["reed", "fern"],
    });
    expect(ask("Was the invoice late?")).toEqual({ answer: null, citations: [] });
  });
  it("abstains on unrelated questions", () => {
    expect(ask("Who approved the budget?")).toEqual({ answer: null, citations: [] });
    expect(ask("What is their hiring plan?")).toEqual({ answer: null, citations: [] });
  });
});

describe("independent revision and intent cases", () => {
  const transcript = [
    line("maple", 1, "The kickoff is September 8, 2026."),
    line("alder", 2, "I misstated the kickoff date. The original target was September 10, 2026."),
    line("willow", 3, "Kickoff moved to September 14, 2026 because the lab might close."),
    line("larch", 4, "The deal advanced into procurement."),
    line("yew", 5, "An approved budget of £7100 covers the lease."),
    line("holly", 6, "The inventory is due September 3, 2026."),
    line("beech", 7, "We delivered the inventory September 1, 2026."),
    line("fig", 8, "The kickoff date is unknown."),
  ];
  const read = (prompt: string, day = 7) =>
    answerTimeline(transcript, { accountId: "elm", asOf: `2026-08-0${day}T18:00:00Z`, prompt });
  it("corrects a misstatement and distinguishes a subsequent reschedule", () => {
    expect(read("When is the kickoff?", 2)).toEqual({ answer: "2026-09-10", citations: ["alder"] });
    expect(read("What was the original kickoff date?")).toEqual({
      answer: "2026-09-10",
      citations: ["alder"],
    });
    expect(read("When is kickoff?")).toEqual({ answer: "2026-09-14", citations: ["willow"] });
    expect(read("When is kickoff?", 8)).toEqual({ answer: null, citations: [] });
  });
  it("grounds explicit stage transitions and currency", () => {
    expect(read("Which stage is the deal in?").answer).toBe("procurement");
    expect(read("What was the approved budget?").answer).toBe("7100 GBP");
  });
  it("declines unsupported attributes and yes/no questions", () => {
    expect(read("What is the kickoff venue?").answer).toBeNull();
    expect(read("Was the budget approved?").answer).toBeNull();
  });
  it("answers the requested relative delivery classification", () => {
    expect(
      read("Was inventory delivered before or after the deadline? Reply with one word."),
    ).toEqual({ answer: "before", citations: ["holly", "beech"] });
  });
});

it("withholds conflicting assertions in one utterance", () => {
  const source = line("osier", 13, "Kickoff is October 9, 2026. Kickoff is October 11, 2026.");
  expect(
    answerTimeline([source], {
      accountId: "elm",
      asOf: source.recordedAt,
      prompt: "When is kickoff?",
    }),
  ).toEqual({ answer: null, citations: [] });
});

it("grounds kickoff targets and stages in their own clause", () => {
  const rows = [
    line("juniper", 9, "The opportunity is in legal review and the proposal is ready."),
    line(
      "acacia",
      10,
      "We scheduled the kickoff for October 18, 2026 so the partners could attend.",
    ),
  ];
  const read = (prompt: string) =>
    answerTimeline(rows, { accountId: "elm", asOf: "2026-08-11T00:00:00Z", prompt });
  expect(read("What is our kickoff target?")).toEqual({
    answer: "2026-10-18",
    citations: ["acacia"],
  });
  expect(read("What is our current stage?")).toEqual({
    answer: "legal review",
    citations: ["juniper"],
  });
  expect(read("What is our target kickoff location?").answer).toBeNull();
});

it("matches possessive subjects without borrowing a different commitment", () => {
  const rows = [
    line("red", 1, "Juniper's compliance checklist is due November 12, 2026."),
    line("amber", 2, "We sent Juniper’s compliance checklist on November 13, 2026."),
    line("blue", 3, "We sent Juniper's compliance certificate on November 10, 2026."),
    line("green", 4, "We sent Juniper's compliance checklist on November 11, 2026.", "birch"),
  ];
  for (const prompt of [
    "Was Juniper’s compliance checklist sent before or after its deadline?",
    "Was Juniper's compliance checklist sent before or after the deadline?",
  ]) {
    expect(
      answerTimeline(rows, { accountId: "elm", asOf: "2026-08-05T00:00:00Z", prompt }),
    ).toEqual({ answer: "after", citations: ["red", "amber"] });
  }
});
it("does not treat a cancellation marker as a previous date", () => {
  const rows = [
    line("stone", 1, "The kickoff was cancelled."),
    line("moss", 2, "Kickoff is November 11, 2026."),
  ];
  expect(
    answerTimeline(rows, {
      accountId: "elm",
      asOf: rows[1]?.recordedAt ?? "",
      prompt: "What was the previous kickoff date?",
    }),
  ).toEqual({ answer: null, citations: [] });
});

it("keeps event dates separate from invitations and planning discussions", () => {
  const rows = [
    line("cress", 1, "The kickoff is February 23, 2027."),
    line("fennel", 2, "We sent the kickoff invitation on February 5, 2027."),
    line("thyme", 3, "We held a meeting about scheduling the kickoff on February 8, 2027."),
  ];
  expect(
    answerTimeline(rows, {
      accountId: "elm",
      asOf: "2026-08-04T00:00:00Z",
      prompt: "When is kickoff?",
    }),
  ).toEqual({ answer: "2027-02-23", citations: ["cress"] });
});
it("preserves confirmed history through cancellation and discards a misstated target", () => {
  const rows = [
    line("sage", 1, "Kickoff is March 8, 2027."),
    line("mint", 2, "I misstated the kickoff date. The original date was March 10, 2027."),
    line("dill", 3, "Kickoff moved to March 16, 2027."),
    line("anise", 4, "Kickoff was cancelled."),
  ];
  const read = (prompt: string, day: number) =>
    answerTimeline(rows, { accountId: "elm", asOf: `2026-08-0${day}T13:00:00Z`, prompt });
  expect(read("What was the previous kickoff target?", 2)).toEqual({ answer: null, citations: [] });
  expect(read("What was the previous kickoff target?", 3)).toEqual({
    answer: "2027-03-10",
    citations: ["mint"],
  });
  expect(read("When was the original kickoff?", 4)).toEqual({
    answer: "2027-03-10",
    citations: ["mint"],
  });
});

it("abstains for explicit other accounts and resolves nested slug names", () => {
  const rows = [
    line("silver", 1, "The stage is discovery.", "aster"),
    line("gold", 2, "The stage is negotiation.", "birch"),
    line("bronze", 3, "The stage is proposal.", "birch-canyon"),
  ];
  const read = (accountId: string, prompt: string) =>
    answerTimeline(rows, { accountId, asOf: "2026-08-05T00:00:00Z", prompt });
  expect(read("aster", "What stage is Birch in?")).toEqual({ answer: null, citations: [] });
  expect(read("birch", "What is Birch Canyon’s stage?")).toEqual({ answer: null, citations: [] });
  expect(read("birch-canyon", "What is Birch Canyon’s stage?")).toEqual({
    answer: "proposal",
    citations: ["bronze"],
  });
  expect(read("aster", "What is Aster's stage compared with Birch?")).toEqual({
    answer: null,
    citations: [],
  });
});

it("binds date-first scheduling to the kickoff itself", () => {
  const rows = [
    line("fernleaf", 1, "We are aiming for April 18, 2027 for our project kickoff."),
    line("rockrose", 2, "We reserved April 21, 2027 for the planning session for kickoff."),
    line("seafoam", 3, "April 25, 2027 was earmarked for our kickoff."),
    line("copper", 4, "We targeted April 29, 2027 for the kickoff invitation."),
  ];
  const read = (day: number) =>
    answerTimeline(rows, {
      accountId: "elm",
      asOf: `2026-08-0${day}T13:00:00Z`,
      prompt: "What is the kickoff target?",
    });
  expect(read(2)).toEqual({ answer: "2027-04-18", citations: ["fernleaf"] });
  expect(read(4)).toEqual({ answer: "2027-04-25", citations: ["seafoam"] });
});

it("accepts confirmation naming a date as the kickoff", () => {
  const source = line(
    "cypress",
    6,
    "The customer confirmed May 17, 2027 as its pilot kickoff date.",
  );
  expect(
    answerTimeline([source], {
      accountId: "elm",
      asOf: source.recordedAt,
      prompt: "When is kickoff?",
    }),
  ).toEqual({ answer: "2027-05-17", citations: ["cypress"] });
});

it("does not confuse the date of an announcement with its subject's scheduled date", () => {
  const rows = [
    line("rust", 1, "The kickoff will be on December 17, 2027."),
    line("slate", 2, "The kickoff was officially announced on December 2, 2027."),
    line("teal", 3, "The kickoff date was published on December 4, 2027."),
    line("plum", 4, "The kickoff was rescheduled for December 20, 2027."),
  ];
  const read = (day: number) =>
    answerTimeline(rows, {
      accountId: "elm",
      asOf: `2026-08-0${day}T13:00:00Z`,
      prompt: "When is kickoff?",
    });
  expect(read(3)).toEqual({ answer: "2027-12-17", citations: ["rust"] });
  expect(read(4)).toEqual({ answer: "2027-12-20", citations: ["plum"] });
});

it.each(["before", "after"])(
  "treats %s a date as a bound and clears a superseded exact date",
  (bound) => {
    const scheduled = line("umber", 1, "The kickoff starts on May 1, 2027.");
    const bounded = line("sienna", 2, `The kickoff starts ${bound} May 8, 2027.`);
    const read = (rows: TimelineSource[]) =>
      answerTimeline(rows, {
        accountId: "elm",
        asOf: bounded.recordedAt,
        prompt: "When is kickoff?",
      });
    expect(read([scheduled])).toEqual({ answer: "2027-05-01", citations: ["umber"] });
    expect(read([bounded])).toEqual({ answer: null, citations: [] });
    expect(read([scheduled, bounded])).toEqual({ answer: null, citations: [] });
  },
);
