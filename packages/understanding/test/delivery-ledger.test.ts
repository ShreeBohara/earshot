import { describe, expect, it } from "vitest";
import { type TimelineSource, timelineAt } from "../src/timeline";
import { answerDeliveryLedger } from "../src/timeline/delivery-ledger";

function row(id: string, day: number, text: string, accountId = "north"): TimelineSource {
  return {
    id,
    sessionId: "meeting",
    utteranceId: id,
    accountId,
    text,
    recordedAt: `2026-07-${String(day).padStart(2, "0")}T10:00:00Z`,
  };
}
const records = [
  row("promise", 1, "Nico agreed to send the wiring plan by July 8."),
  row(
    "revision",
    3,
    "Nico got a revised date from procurement: the wiring plan can wait until July 12.",
  ),
  row("send", 10, "Nico emailed the wiring plan on July 9."),
  row("arrival", 14, "The wiring plan arrived on July 11."),
  row("other", 7, "The wiring plan arrived on July 6.", "south"),
];
const ask = (q: string, day = 14, data = records) =>
  answerDeliveryLedger(timelineAt(data, "north", row("", day, "").recordedAt), q);

describe("delivery ledger", () => {
  it("compares explicit event dates with the original and revised commitment", () => {
    expect(ask("Was the plan sent before, on, or after the original date?")).toEqual({
      answer: "after",
      citations: ["promise", "send"],
    });
    expect(ask("Was the plan sent before, on, or after the revised date?")).toEqual({
      answer: "before",
      citations: ["revision", "send"],
    });
    expect(ask("How many days elapsed from sending the wiring plan to its arrival?")).toEqual({
      answer: "2",
      citations: ["send", "arrival"],
    });
    expect(
      ask("How many days elapsed from sending the wiring plan to its arrival?", 10)?.answer,
    ).toBeNull();
  });
  it("requires explicitly paired items for cross-item intervals and respects named senders", () => {
    const data = [
      row("first", 8, "Ava sent the red invoice on July 8."),
      row("last", 10, "The blue sheet arrived on July 10."),
    ];
    expect(
      ask("How many days elapsed between sending the invoice and its arrival?", 14, data)?.answer,
    ).toBeNull();
    expect(
      ask("How many days separated invoice dispatch and sheet receipt?", 14, data)?.answer,
    ).toBe("2");
    expect(
      ask("How many days separated sheet dispatch and invoice receipt?", 14, data)?.answer,
    ).toBeNull();
    expect(
      ask("Did Iris send the plan before, on, or after the original date?")?.answer,
    ).toBeNull();
    expect(ask("Did Nico send the plan before, on, or after the original date?")?.answer).toBe(
      "after",
    );
  });
  it("abstains on conflicting commitments at the same instant", () => {
    const data = [...records, row("conflict", 3, "The wiring plan can wait until July 15.")];
    expect(ask("What is the current deadline for the plan?", 14, data)?.answer).toBeNull();
  });
  it("binds suggestions, replies and signatures to both actor and subject", () => {
    const data = [
      row("offer", 1, "Ruth suggested July 8 for the fabric board. Owen said he would check."),
      row("signed", 9, "Inez signed for the fabric board on July 9."),
    ];
    expect(ask("Which date did Ruth suggest for the fabric board?", 14, data)?.answer).toBe(
      "2026-07-08",
    );
    expect(ask("Which date did Ruth suggest for the circuit board?", 14, data)?.answer).toBeNull();
    expect(ask("Which date did Kai suggest for the fabric board?", 14, data)?.answer).toBeNull();
    expect(
      ask("How did Owen respond to the proposed date for the circuit board?", 14, data)?.answer,
    ).toBeNull();
    expect(
      ask("How did Owen respond to the proposed date for the permit?", 14, data)?.answer,
    ).toBeNull();
    expect(
      ask("How did Kai respond to the proposed date for the fabric board?", 14, data)?.answer,
    ).toBeNull();
    expect(ask("Which deliverable did Inez sign for?", 14, data)?.answer).toBe("fabric board");
    expect(ask("Which deliverable did Kai sign for?", 14, data)?.answer).toBeNull();
  });
  it("checks event dates, methods, and interrogative evidence", () => {
    const data = [
      row("email", 8, "Li emailed the fabric board on July 7."),
      row("future", 8, "Jo collected the fabric board on July 10."),
      row("query", 9, "Li asked who signed for the fabric board on July 7."),
    ];
    expect(ask("How did the buyer get the fabric board?", 14, data)?.answer).toBeNull();
    expect(ask("Which deliverable did Jo sign for?", 14, data)?.answer).toBeNull();
    expect(ask("When did Li ship the fabric board?", 14, data)?.answer).toBeNull();
    expect(ask("When did Li email the fabric board?", 14, data)?.answer).toBe("2026-07-07");
    expect(
      ask("When did Jo collect the fabric board?", 14, [
        row("explicit", 8, "Jo collected the fabric board on December 12, 2025."),
      ])?.answer,
    ).toBe("2025-12-12");
    expect(
      ask("When did Jo collect the fabric board?", 14, [
        row("future", 8, "Jo collected the fabric board on December 12, 2027."),
      ])?.answer,
    ).toBeNull();
    expect(
      ask("When did Li email the fabric board?", 14, [
        row("query", 9, "Jo asked who emailed the fabric board on July 8."),
      ])?.answer,
    ).toBeNull();
  });
  it("selects an actor by commitment date and compares equal fractional instants", () => {
    const data = [
      row("a", 1, "Li agreed to send the fabric board by July 7."),
      row("b", 2, "Jo agreed to send the fabric board by July 12."),
    ];
    expect(ask("Who agreed to send the fabric board by July 12?", 14, data)?.answer).toBe("Jo");
    expect(ask("Who agreed to send the fabric board?", 14, data)?.answer).toBeNull();
    const fractional = [
      {
        ...row("a", 1, "The fabric board can wait until July 7."),
        recordedAt: "2026-07-01T00:00:00.000100Z",
      },
      {
        ...row("b", 1, "The fabric board can wait until July 8."),
        recordedAt: "2026-07-01T00:00:00.0001Z",
      },
    ];
    expect(
      ask("What is the current deadline for the fabric board?", 14, fractional)?.answer,
    ).toBeNull();
  });
  it("binds a gerund commitment and recipient-first dispatch to the same customer and item", () => {
    const data = [
      row("promise", 1, "We committed to sending the trial ledger to Silver Cove by July 6, 2026."),
      row("sent", 9, "We sent Silver Cove the trial ledger on July 8, 2026."),
    ];
    const timing = (name: string, item: string) =>
      `Was ${name}’s ${item} sent before, on, or after its promised send date?`;
    expect(ask(timing("Silver Cove", "trial ledger"), 14, data)).toEqual({
      answer: "after",
      citations: ["promise", "sent"],
    });
    expect(ask(timing("Other Bay", "trial ledger"), 14, data)?.answer).toBeNull();
    expect(ask(timing("Silver Cove", "travel ledger"), 14, data)?.answer).toBeNull();
    expect(
      ask(timing("Silver Cove", "trial ledger"), 14, [
        ...data.slice(0, 1),
        row("sent", 9, "We sent Other Bay the trial ledger on July 8, 2026."),
      ])?.answer,
    ).toBeNull();
  });
  it("attributes pickup to the evidenced person", () => {
    const data = [row("receipt", 10, "Mina picked up the copper sheet on July 9, 2026.")];
    expect(ask("How did Vera receive the copper sheet?", 14, data)?.answer).toBeNull();
    expect(ask("How did Mina receive the copper sheet?", 14, data)?.answer).toBe("pickup");
  });
  it("checks the item on a paraphrased response question", () => {
    const data = [
      row("offer", 4, "Inez proposed July 9 for the copper sheet."),
      row("reply", 6, "Mina declined the copper sheet date."),
    ];
    expect(
      ask(
        "What did they say when they responded to the proposed date for the steel sheet?",
        14,
        data,
      )?.answer,
    ).toBeNull();
    expect(
      ask(
        "What did they say when they responded to the proposed date for the copper sheet?",
        14,
        data,
      )?.answer,
    ).toBe("declined");
  });
  it("clears a deadline explicitly denied after a commitment", () => {
    const data = [
      row("original", 1, "Mina will send the copper sheet by July 12."),
      row("withdrawn", 8, "We don’t have a deadline for the copper sheet anymore."),
    ];
    expect(ask("What is the current deadline for the copper sheet?", 14, data)?.answer).toBeNull();
    expect(ask("What is the current deadline for the copper sheet?", 4, data)?.answer).toBe(
      "2026-07-12",
    );
  });
  it("keeps rejection of an item or its contents separate from its deadline", () => {
    const start = row("due", 1, "Liv will send the floor plan by July 12.");
    for (const refusal of [
      "Liv declined the floor plan.",
      "Liv declined the typeface in the floor plan.",
    ]) {
      const data = [start, row("rejection", 6, refusal)];
      expect(ask("What is the current deadline for the floor plan?", 14, data)?.answer).toBe(
        "2026-07-12",
      );
      expect(
        ask("How did Liv respond to the proposed date for the floor plan?", 14, data)?.answer,
      ).toBeNull();
    }
  });
  it("requires an evidenced owner even when the entire history has no recipients", () => {
    const data = [
      row("due", 1, "Liv will send the floor plan by July 12."),
      row("sent", 9, "Liv sent the floor plan on July 8."),
    ];
    expect(
      ask("Was Zane’s floor plan sent before, on, or after the deadline?", 14, data)?.answer,
    ).toBeNull();
    expect(ask("When did Liv send Cascade’s floor plan?", 14, data)?.answer).toBeNull();
  });
  it("keeps pickup distinct from a subsequent handoff in the same sentence", () => {
    const data = [
      row("transfer", 10, "Mina picked up the copper sheet on July 9, 2026 and gave it to Vera."),
    ];
    expect(ask("How did Vera receive the copper sheet?", 14, data)?.answer).toBeNull();
    expect(ask("How did Mina receive the copper sheet?", 14, data)?.answer).toBe("pickup");
  });
  it("binds the complete actor name when asking which item was signed for", () => {
    const data = [row("signed", 10, "Ida Park signed for the fabric board on July 9.")];
    expect(ask("Which deliverable did Ida Park sign for?", 14, data)?.answer).toBe("fabric board");
    expect(ask("Which deliverable did Iris Park sign for?", 14, data)?.answer).toBeNull();
    expect(ask("Which deliverable did Ida sign for?", 14, data)?.answer).toBeNull();
  });
  it("requires evidence for an explicitly revised date", () => {
    const data = records.filter((r) => r.id !== "revision");
    expect(ask("What is the revised due date for the wiring plan?", 14, data)?.answer).toBeNull();
    expect(
      ask("Was the plan sent before, on, or after the revised date?", 14, data)?.answer,
    ).toBeNull();
  });
  it("keeps a withdrawn deadline out of current comparisons", () => {
    const data = [
      ...records,
      row("withdraw", 4, "The buyer cancelled the deadline for the wiring plan."),
    ];
    expect(ask("What is the current deadline for the plan?", 14, data)?.answer).toBeNull();
  });
  it("abstains on contradictory receipt dates, ambiguous names and missing dates", () => {
    expect(
      ask("When did they receive the plan?", 14, [
        ...records,
        row("clash", 13, "The wiring plan arrived on July 12."),
      ])?.answer,
    ).toBeNull();
    expect(
      ask("Was the plan sent before, on, or after its due date?", 14, [
        ...records,
        row("second", 2, "Ada will send the staffing plan by July 3."),
      ])?.answer,
    ).toBeNull();
    expect(
      ask("When did they actually send the plan?", 14, [
        ...records.slice(0, 1),
        row("vague", 10, "Nico emailed the wiring plan."),
      ])?.answer,
    ).toBeNull();
  });
  it("keeps promised, negated and actual actions distinct", () => {
    expect(
      ask("When did they actually send the wiring plan?", 14, [
        ...records.slice(0, 1),
        row("deny", 9, "Nico never emailed the wiring plan."),
      ])?.answer,
    ).toBeNull();
    expect(ask("Who promised to send the plan?")?.answer).toBe("Nico");
    expect(ask("What was the weather?")).toBeUndefined();
  });
});

it("keeps an interrogative report from establishing dispatch", () => {
  const asked = [row("ask", 10, "Nico emailed the wiring plan on July 9?")];
  expect(ask("When did Nico send the wiring plan?", 14, asked)?.answer ?? null).toBeNull();
});

it("requires a complete dispatch verb before comparing an event to its deadline", () => {
  const deadline = row("due", 5, "The wiring plan is due on July 12, 2026.");
  const obsolete = row("obsolete", 10, "The wiring plan went out-of-date on July 9, 2026.");
  const sent = row("sent", 10, "The wiring plan went out on July 9, 2026.");
  const prompt = "Was the wiring plan sent before, on, or after the deadline?";
  expect(ask(prompt, 14, [deadline, obsolete])?.answer ?? null).toBeNull();
  expect(ask(prompt, 14, [deadline, sent])).toEqual({
    answer: "before",
    citations: ["due", "sent"],
  });
});
