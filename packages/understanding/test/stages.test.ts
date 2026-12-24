import { describe, expect, it } from "vitest";
import { carryingSpans, checkField, type FieldKind } from "../src/faithfulness";
import { DEAL_STAGE_LABELS, hintsAtStage, spokenStages, stageReadings } from "../src/stages";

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

describe("hintsAtStage", () => {
  it.each([
    ["Closed won", "they signed this morning"],
    ["Closed won", "market closed one"],
    ["Closed won", "the purchase order came through"],
    ["Closed won", "we got the P.O. today"],
    ["Closed won", "they bought it"],
    ["Closed won", "it's a done deal"],
    ["Closed won", "we landed it"],
    ["Closed lost", "they aren't going ahead"],
    ["Closed lost", "they went with someone else"],
    ["Closed lost", "they chose a competitor"],
    ["Closed lost", "they went another way"],
    ["Closed lost", "their board pulled the plug"],
    ["Contract sent", "the paperwork went out"],
    ["Contract sent", "contact sent over"],
    ["Decision maker bought in", "their CFO approved it"],
    ["Legal review", "with the lawyers"],
  ])("%s may be what “%s” means", (stage, quote) => {
    expect(hintsAtStage(stage, quote)).toBe(true);
  });

  it.each([
    ["Closed won", "is a go"],
    ["Closed won", "agreed to it on the phone"],
    ["Closed won", "they said yes"],
    ["Closed won", "good to go"],
    ["Contract sent", "they're happy with the plan"],
    ["Qualified to buy", "wants to talk again"],
  ])("%s isn't in “%s”", (stage, quote) => {
    expect(hintsAtStage(stage, quote)).toBe(false);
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

describe("spokenStages", () => {
  const stages = (text: string) => spokenStages(text).map(({ stage }) => stage);

  it("hears every listed stage, whatever its case or hyphens", () => {
    for (const label of DEAL_STAGE_LABELS) {
      expect(stages(`Move it to ${label.toLowerCase()} today.`)).toEqual([label]);
      expect(stages(`it's ${label.toUpperCase().replaceAll(" ", "-")}`)).toEqual([label]);
    }
  });

  it.each([
    ["Counter signed the site rollout this morning. So market closed won.", ["Closed won"]],
    ["When I called they'd signed, so mark it closed won.", ["Closed won"]],
    ["Once they saw the price they signed, so it's closed won.", ["Closed won"]],
    ["Don't forget to mark it closed won.", ["Closed won"]],
    ["It's not closed lost, it's closed won.", ["Closed won"]],
    ["It went from contract sent to closed won.", ["Closed won"]],
    ["Still, call it closed won.", ["Closed won"]],
    ["It was $1.5 million, closed won.", ["Closed won"]],
    ["Closed won. Not bad.", ["Closed won"]],
  ])("counts a move: %s", (text, expected) => {
    expect(stages(text)).toEqual(expected);
  });

  it.each([
    "It isn't closed won yet.",
    "It's not closed won.",
    "Closed won? Not yet.",
    "The closed won isn't official.",
    "Once it's closed won, I'll send the kit.",
    "Once legal signs, it's closed won.",
    "I'll call them when it's closed won.",
    "Mark it closed won once legal signs.",
    "It's closed won if they agree to the terms.",
    "Keep the Harborview Marine renewal at contract sent, but the close date slips to January 20th.",
    "It's still at contract sent.",
    "We closed it and we won.",
    "They enclosed won tons.",
    "",
  ])("doesn't count: %s", (text) => {
    expect(stages(text)).toEqual([]);
  });

  it("gives the sentence, and the reason a “so” points back to", () => {
    expect(spokenStages("We met. They signed. So mark it closed won. Bye.")).toEqual([
      {
        stage: "Closed won",
        sentence: "So mark it closed won.",
        said: "They signed. So mark it closed won.",
      },
    ]);
    expect(spokenStages("They signed. Mark it closed won")[0]?.said).toBe("Mark it closed won");
  });

  it("reads a long turn without a stall", () => {
    const started = performance.now();
    spokenStages("once closed won ".repeat(1500));
    spokenStages("a.b".repeat(10_000));
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
