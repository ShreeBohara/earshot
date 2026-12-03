import { describe, expect, it } from "vitest";
import type { TimelineSource } from "../src/timeline";
import { answerMoneyLedger } from "../src/timeline/money-ledger";

function row(id: string, text: string, accountId = "A"): TimelineSource {
  return {
    id,
    text,
    accountId,
    utteranceId: id,
    sessionId: "s",
    recordedAt: `2026-01-${id.padStart(2, "0")}T00:00:00Z`,
  };
}
const pledge = row("1", "The board approved ten thousand Canadian dollars for signage.");
const uplift = row(
  "2",
  "The board approved an additional two thousand Canadian dollars for signage.",
);
const confirmed = row("3", "The signed limit for signage is twelve thousand Canadian dollars.");
const canceled = row("4", "The board revoked the signage approval.");
const ledger = [pledge, uplift, confirmed, canceled];
describe("account budget ledger", () => {
  it("accumulates incremental authorizations and replaces the chain with an authoritative total", () => {
    expect(answerMoneyLedger(ledger.slice(0, 2), "Signed signage budget, CAD plus digits")).toEqual(
      { answer: "CAD 12000", citations: ["1", "2"] },
    );
    expect(
      answerMoneyLedger(ledger.slice(0, 3), "Signed signage budget, digits followed by CAD"),
    ).toEqual({ answer: "12000 CAD", citations: ["3"] });
    expect(
      answerMoneyLedger(ledger.slice(0, 3), "How much higher is the signed signage limit? Use CAD"),
    ).toEqual({ answer: "CAD 2000", citations: ["1", "3"] });
  });
  it("withdraws an approval without treating it as zero expenditure", () => {
    expect(answerMoneyLedger(ledger, "Is signage approved? Yes or No")).toEqual({
      answer: "No",
      citations: ["4"],
    });
    expect(answerMoneyLedger(ledger, "Signed signage budget in CAD")?.answer).toBeNull();
    expect(answerMoneyLedger(ledger, "What was spent on signage? CAD")?.answer).toBeNull();
  });
  it("sums named lines independently and requires both", () => {
    const rows = [pledge, row("2", "The board authorized CAD 1500 for lighting.")];
    expect(
      answerMoneyLedger(rows, "Combined approved funds for signage and lighting in CAD"),
    ).toEqual({ answer: "CAD 11500", citations: ["1", "2"] });
    expect(
      answerMoneyLedger(rows, "Combined approved funds for signage and catering in CAD")?.answer,
    ).toBeNull();
    expect(
      answerMoneyLedger(rows, "Approved funds for signage and catering? CAD")?.answer,
    ).toBeNull();
  });
  it("keeps contemporaneous discrepancies unresolved", () => {
    const dispute = {
      ...row("2", "The board approved CAD 2300 for signage."),
      recordedAt: pledge.recordedAt,
    };
    expect(answerMoneyLedger([pledge, dispute], "Signed signage budget CAD")?.answer).toBeNull();
  });
  it("does not use a full request as the portion a reviewer declined", () => {
    const rows = [
      row("1", "Operations requested twelve thousand euros for translation."),
      row("2", "The director declined part of the translation request."),
    ];
    expect(
      answerMoneyLedger(
        rows,
        "What part of the translation request did the director reject? Give EUR and digits.",
      ),
    ).toEqual({ answer: null, citations: [] });
  });
  it("checks the asserted numeric amount and currency in approval questions", () => {
    const records = [row("1", "Alina approved £250 for cables.")];
    for (const q of [
      "Was GBP 125 approved for cables? Yes or no",
      "Was EUR 250 approved for cables? Yes or no",
      "Was 125 approved for cables? Yes or no",
      "Was more than GBP 250 approved for cables? Yes or no",
    ])
      expect(answerMoneyLedger(records, q)?.answer).toBeNull();
    expect(answerMoneyLedger(records, "Was GBP 250 approved for cables? Yes or no")?.answer).toBe(
      "Yes",
    );
  });
  it("distinguishes an approver from an observer and handles negated approval", () => {
    const approved = [row("1", "Alina approved £250 for cables.")];
    for (const q of [
      "Did Raoul approve the cables? Yes or no",
      "Were cables approved by Raoul? Yes or no",
      "What amount did Raoul approve for cables in GBP?",
    ])
      expect(answerMoneyLedger(approved, q)?.answer).toBeNull();
    expect(answerMoneyLedger(approved, "Did Alina approve the cables? Yes or no")?.answer).toBe(
      "Yes",
    );
    for (const text of [
      "Raoul requested that Alina approve GBP 250 for cables.",
      "Raoul reported that Alina approved GBP 250 for cables.",
    ])
      expect(
        answerMoneyLedger([row("1", text)], "Did Raoul approve cables? Yes or no")?.answer,
      ).not.toBe("Yes");
    expect(
      answerMoneyLedger(
        [row("1", "Alina never approved £250 for cables.")],
        "Approved cables budget in GBP",
      )?.answer,
    ).toBeNull();
  });
  it("keeps newer currencies and separates qualified lines sharing a noun", () => {
    const records = [
      row("1", "Alina approved GBP 250 for medical equipment."),
      row("2", "Alina approved GBP 400 for testing equipment."),
    ];
    expect(answerMoneyLedger(records, "Approved equipment budget GBP")?.answer).toBeNull();
    expect(answerMoneyLedger(records, "Approved medical equipment budget GBP")?.answer).toBe(
      "GBP 250",
    );
    expect(
      answerMoneyLedger(
        [
          row("1", "Alina approved GBP 250 for medical equipment."),
          row("3", "Alina approved EUR 150 for medical equipment."),
        ],
        "Approved medical equipment budget GBP",
      )?.answer,
    ).toBeNull();
  });
  it("keeps forecasts and questions out of the fact history", () => {
    for (const text of [
      "They plan to spend USD 4000 on travel.",
      "Rosa expects they will spend USD 4000 on travel.",
      "The projected travel cost is USD 4000.",
    ])
      expect(
        answerMoneyLedger([row("1", text)], "Actual travel spend in USD")?.answer ?? null,
      ).toBeNull();
    const pending = row(
      "1",
      "Rosa approved USD 120 for folders. Did Rosa approve USD 900 for folders?",
    );
    expect(answerMoneyLedger([pending], "Approved folders budget USD")).toEqual({
      answer: "USD 120",
      citations: ["1"],
    });
    expect(
      answerMoneyLedger(
        [row("1", "Rosa approved USD 900 for folders?")],
        "Approved folders budget USD",
      )?.answer ?? null,
    ).toBeNull();
  });
  it("compares equivalent timestamp spellings and preserves submillisecond ordering", () => {
    const one = row("1", "Rosa approved USD 120 for folders.");
    const two = row("2", "Rosa approved USD 900 for folders.");
    const query = "Approved folders budget USD";
    expect(
      answerMoneyLedger([one, { ...two, recordedAt: one.recordedAt.replace("Z", ".0000Z") }], query)
        ?.answer,
    ).toBeNull();
    expect(
      answerMoneyLedger(
        [one, { ...two, recordedAt: one.recordedAt.replace("Z", ".00001Z") }],
        query,
      )?.answer,
    ).toBe("USD 900");
    expect(
      answerMoneyLedger([{ ...one, text: `${one.text} ${two.text}` }], query)?.answer,
    ).toBeNull();
  });
  it("attributes an unchanged amount to the named account's approving department", () => {
    const records = [
      row("1", "Cedar Quartz's purchasing team approved a workshop budget of 2,700 GBP today."),
      row("2", "Cedar Quartz confirmed their approved workshop budget is still 2,700 GBP."),
    ];
    const query =
      "What workshop budget had purchasing approved for Cedar Quartz by the cutoff? Give the amount as digits followed by GBP.";
    expect(answerMoneyLedger(records, query)).toEqual({ answer: "2700 GBP", citations: ["1"] });
    expect(answerMoneyLedger(records, query.replace("purchasing", "payroll"))?.answer).toBeNull();
    const switched = [
      ...records,
      row("3", "Payroll approved a workshop budget of 2,700 GBP for Cedar Quartz."),
    ];
    expect(answerMoneyLedger(switched, query)?.answer).toBeNull();
  });
  it("keeps the qualifier of a payment and avoids treating a transaction as total spend", () => {
    const records = [row("1", "They spent USD 4000 on winter travel.")];
    expect(
      answerMoneyLedger(records, "How much was spent on spring travel? Use USD")?.answer,
    ).toBeNull();
    expect(answerMoneyLedger(records, "How much was spent on winter travel? Use USD")?.answer).toBe(
      "USD 4000",
    );
    const multiple = [
      row("1", "They spent USD 4000 on travel."),
      row("2", "They spent USD 1000 on travel."),
    ];
    expect(answerMoneyLedger(multiple, "What was total travel spend in USD?")?.answer).toBeNull();
  });
  it("derives each adjustment's sign from its own budget clause", () => {
    const initial = row("1", "The council approved GBP 3200 for benches.");
    const update = row(
      "2",
      "The lamp budget was cut by GBP 130. The council approved an additional GBP 400 for benches.",
    );
    const balance = "What is the approved benches budget in GBP?";
    expect(answerMoneyLedger([initial, update], balance)).toEqual({
      answer: "GBP 3600",
      citations: ["1", "2"],
    });
    expect(
      answerMoneyLedger([initial, update], "What was the amount of the benches top-up in GBP?"),
    ).toEqual({ answer: "GBP 400", citations: ["2"] });
    const decrease = row("2", "The approved benches budget was reduced by GBP 400.");
    expect(answerMoneyLedger([initial, decrease], balance)?.answer).toBe("GBP 2800");
    const conflict = { ...decrease, id: "3" };
    expect(answerMoneyLedger([initial, update, conflict], balance)?.answer).toBeNull();
  });
  it("requires a shared expense scope for balances", () => {
    const approved = row("1", "Rita approved GBP 9000 for travel.");
    const restricted = row("2", "They spent GBP 1000 on staff travel.");
    expect(
      answerMoneyLedger([approved, restricted], "How much travel funding went unused in GBP?")
        ?.answer,
    ).toBeNull();
    expect(
      answerMoneyLedger(
        [approved, row("2", "They spent GBP 1000 on travel.")],
        "How much travel funding went unused in GBP?",
      ),
    ).toEqual({ answer: "GBP 8000", citations: ["1", "2"] });
  });
  it("requires evidence of approval beyond the planning figure", () => {
    for (const text of [
      "The travel budget is awaiting approval at USD 4000.",
      "The travel budget is USD 4000.",
    ]) {
      expect(answerMoneyLedger([row("1", text)], "Give the approved travel budget in USD")).toEqual(
        { answer: null, citations: [] },
      );
    }
  });
  it("uses the signed direction of a change and the amount of an increment", () => {
    const first = row("1", "The treasurer approved USD 4000 for travel.");
    const reduced = row("2", "The treasurer approved USD 3500 for travel.");
    const topup = row("3", "The treasurer approved an additional USD 100 for travel.");
    expect(
      answerMoneyLedger([first, reduced], "How much did the travel approval increase? Use USD")
        ?.answer,
    ).toBeNull();
    expect(
      answerMoneyLedger(
        [first, reduced, topup],
        "What was the amount of the travel top-up in USD?",
      ),
    ).toEqual({ answer: "USD 100", citations: ["3"] });
  });
  it("retains requested subject qualifiers even when there is only one candidate", () => {
    const records = [row("1", "Rosa approved USD 4000 for the staff travel program.")];
    expect(
      answerMoneyLedger(records, "What was the approved executive travel budget? Use USD")?.answer,
    ).toBeNull();
    expect(
      answerMoneyLedger(records, "What was the approved staff travel budget? Use USD")?.answer,
    ).toBe("USD 4000");
  });
  it("requires an identified line, a single account and an unambiguous amount", () => {
    expect(
      answerMoneyLedger(
        [pledge, row("2", "Signed CAD 500 for tables.", "B")],
        "Signed signage budget CAD",
      )?.answer,
    ).toBeNull();
    expect(answerMoneyLedger([pledge], "Signed catering budget CAD")?.answer).toBeNull();
    expect(
      answerMoneyLedger(
        [row("1", "Finance approved five or six thousand euros for signage.")],
        "Approved signage budget EUR",
      )?.answer,
    ).toBeNull();
  });
});
