import { describe, expect, it } from "vitest";
import { carryingSpans, checkField, type FieldKind } from "../src/faithfulness";
import { stageReadings } from "../src/stages";

const context = {
  turnText: "",
  callTime: "2026-12-22T03:34:57.835Z",
  timeZone: "America/Los_Angeles",
};

describe("a deal stage against its quote", () => {
  const check = (value: string, quote: string) =>
    checkField(
      { field: "stage", kind: "verbatim", value, utterance: quote, span: [0, quote.length] },
      context,
    );

  it("stands when the words say it, whatever the case or the sentence around it", () => {
    for (const quote of ["closed won", "so mark it Closed Won.", "it's closed won, finally"]) {
      expect(check("Closed won", quote)).toMatchObject({ verdict: "supported", flags: [] });
    }
  });

  it.each([
    ["Closed Won", "market closed to win", "Closed lost"],
    ["Closed won", "it's a win", "Closed lost"],
    ["Contract sent", "contact sent over", null],
    ["Presentation scheduled", "the appointment is scheduled", "Appointment scheduled"],
  ])("is a question when they don't: %s from “%s”", (value, quote, other) => {
    const result = check(value, quote);
    expect(result.flags).toEqual([{ kind: "ambiguous_value", field: "stage" }]);
    expect(result.value).toBe(value);
    expect(result.norm?.readings?.[0]).toBe(value);
    expect(result.norm?.readings).toHaveLength(2);
    if (other !== null) expect(result.norm?.readings?.[1]).toBe(other);
  });

  it("keeps the mismatch flag for a stage that isn't listed: there's nothing to offer", () => {
    expect(stageReadings("Legal review", "with the lawyers")).toBeNull();
    expect(check("Legal review", "with the lawyers").flags).toEqual([
      { kind: "value_mismatch", field: "stage" },
    ]);
  });
});

describe("carryingSpans", () => {
  const carrying = (kind: FieldKind, value: string | number, text: string) =>
    carryingSpans(
      { field: "f", kind, value, utterance: text, span: [0, text.length] },
      value,
      context,
    ).map(([start, end]) => text.slice(start, end));

  it.each([
    ["amount", 81_500, "The final amount was 81,500 and after we dropped it", ["81,500"]],
    ["amount", 60_000, "it's sixty thousand, not ninety", ["sixty thousand"]],
    // A range is one expression, so doubt about either end shows.
    ["amount", 60_000, "fifty to sixty thousand now", ["fifty to sixty thousand"]],
    ["date", "2026-12-25", "a plan by Friday", ["Friday"]],
    ["verbatim", "Closed won", "so mark it closed won today", ["closed won"]],
    ["name", "Dana Lee", "with Dana Lee, their manager", ["Dana Lee,"]],
    ["text", "Send the plan", "I have to send them the plan", ["send", "plan"]],
  ] as const)("finds the words that carry a %s", (kind, value, text, expected) => {
    expect(carrying(kind, value, text).map((words) => words.replace(/^by /, ""))).toEqual(expected);
  });

  it("finds none when the words don't say the value, so the whole quote counts", () => {
    expect(carrying("amount", 42, "about 81,500")).toEqual([]);
    expect(carrying("verbatim", "Closed won", "market closed to win")).toEqual([]);
    expect(carrying("text", "Renew", "it is what it is")).toEqual([]);
  });

  it("keeps every content word when free text says something the quote doesn't", () => {
    // The speech engine's doubt about "fifteen" is doubt about the $15,000.
    expect(carrying("text", "Send a $15,000 quote", "send them a fifteen thousand quote")).toEqual([
      "send",
      "fifteen",
      "thousand",
      "quote",
    ]);
  });
});
