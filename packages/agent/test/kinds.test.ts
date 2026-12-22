// Cards of the wrong kind, put right where the words settle it (ADR-0067). The sentences under
// "heard" are what Deepgram heard in the first eight scripts on real providers, with the card the
// model made of each; the rest are the wordings beside them that must stay as they are.
import type { UtteranceFinalV2 } from "@earshot/core";
import { companies, contacts, deals } from "@earshot/demo-crm";
import { buildLinkIndex } from "@earshot/understanding/link";
import { describe, expect, it } from "vitest";
import { settleKinds } from "../src/kinds";
import type { ToolProposal } from "../src/schema";
import { understandTurn } from "../src/understand";

const INDEX = buildLinkIndex([
  ...companies.map(({ id, name, aliases }) => ({ id, kind: "company" as const, name, aliases })),
  ...contacts.map((row) => ({
    id: row.id,
    kind: "contact" as const,
    name: `${row.firstName} ${row.lastName}`,
    aliases: [],
    parentId: row.companyId,
  })),
  ...deals.map((row) => ({
    id: row.id,
    kind: "deal" as const,
    name: row.name,
    aliases: [],
    parentId: row.companyId,
  })),
]);
/** A Thursday. */
const CALL = { callTime: "2026-12-10T18:00:00.000Z", timeZone: "America/Los_Angeles" };

const said = (text: string) => {
  const utterance: UtteranceFinalV2 = {
    utteranceId: "01a1c6e5-0000-7000-8000-000000000001",
    text,
    confidence: 0.95,
    startMs: 0,
    endMs: 6_000,
    witness: "biased",
  };
  return { utterances: [utterance], ...CALL };
};
const settle = (text: string, ...drafts: ToolProposal[]) =>
  settleKinds(drafts, said(text).utterances);
const understood = (text: string, drafts: ToolProposal[], focusEntityId: string | null = null) =>
  understandTurn(drafts, { ...said(text), session: { index: INDEX, focusEntityId, recent: [] } })
    .proposals;

const f = (value: string, quote = value) => ({ value, quote });
type Text = { value: string; quote: string };
const note = (body: Text): ToolProposal => ({ type: "note", target: null, fields: { body } });
const task = (title: Text, dueDate: Text | null = null): ToolProposal => ({
  type: "task",
  target: null,
  fields: { title, dueDate },
});
const commitment = (text: Text, dueDate: Text | null = null): ToolProposal => ({
  type: "commitment",
  target: null,
  fields: { text, counterpart: null, dueDate },
});
const meeting = (title: Text, date: Text | null = null): ToolProposal => ({
  type: "meeting",
  target: null,
  fields: { title, date, time: null, attendees: null },
});
const contact = (name: string, fields: { title?: Text; email?: Text } = {}): ToolProposal => ({
  type: "contact",
  fields: { name: f(name), title: null, company: null, email: null, phone: null, ...fields },
});
describe("a promise in a note", () => {
  it("heard: is a commitment to the person told", () => {
    const text = "I told Dana Li we'd hold Akme's pricing through March.";
    const [card, ...rest] = settle(text, note(f("Hold Akme's pricing through March", text)));
    expect(rest).toEqual([]);
    expect(card).toMatchObject({
      type: "commitment",
      fields: { counterpart: f("Dana Li"), dueDate: null },
    });
  });

  it.each([
    "I told Lena Ortiz over at Northgate that we'll waive the setup fee.",
    "We promised Lena a second training day.",
    "And I assured Lena Ortiz we would keep the old portal running.",
  ])("%s", (text) => {
    expect(settle(text, note(f(text)))).toMatchObject([{ type: "commitment" }]);
  });

  it.each([
    "I told Lena Ortiz we'd already shipped the units.",
    "I told Lena Ortiz we wouldn't match that price.",
    "I told Lena Ortiz we'd need legal to look at it.",
    "I told Lena Ortiz we'd extend the trial if they sign.",
    "I told Lena Ortiz the portal was down on Monday.",
    "Lena Ortiz told me they'd switch vendors.",
  ])("stays a note: %s", (text) => {
    expect(settle(text, note(f(text)))).toMatchObject([{ type: "note" }]);
  });
});

describe("one thing said twice", () => {
  const owed = "I owe Dana Lee a revised quote by Friday.";
  const promise = commitment(f("Send Dana Lee a revised quote", owed), f("2026-12-11", "Friday"));

  it("heard: a debt is the task, with the date only the other card had", () => {
    const [card, ...rest] = settle(owed, task(f("Send Dana Lee a revised quote", owed)), promise);
    expect(rest).toEqual([]);
    expect(card).toMatchObject({ type: "task", fields: { dueDate: { value: "2026-12-11" } } });
  });

  it("a promise is the commitment, in either order", () => {
    const text = "I promised Lena a contract by Friday.";
    const both = [
      task(f("Send Lena a contract", text)),
      commitment(f("Send Lena a contract", text)),
    ];
    expect(settle(text, ...both)).toMatchObject([{ type: "commitment" }]);
    expect(settle(text, ...both.reverse())).toMatchObject([{ type: "commitment" }]);
  });

  const call = (text: string) => [
    meeting(f("Pricing call with Lena", text), f("2026-12-14", "Monday")),
    task(f("Set up a pricing call with Lena", text)),
  ];

  it("a wanted call is the task, and an agreed one the meeting", () => {
    const wanted = "Lena wants a pricing call on Monday.";
    const agreed = "Lena agreed to a pricing call on Monday.";
    expect(settle(wanted, ...call(wanted))).toMatchObject([
      { type: "task", fields: { dueDate: { value: "2026-12-14" } } },
    ]);
    expect(settle(agreed, ...call(agreed))).toMatchObject([{ type: "meeting" }]);
  });

  it.each([
    ["the words don't say which it is", "Pricing call with Lena on Monday."],
    ["it was turned down", "Lena hasn't agreed to a pricing call on Monday."],
  ])("keeps both when %s", (_, text) => {
    expect(settle(text, ...call(text))).toEqual(call(text));
  });

  it("keeps both when the other card quotes other words, or has another day", () => {
    const text = "I promised Lena a contract by Friday.";
    const title = f("Send Lena a contract", text);
    const short = commitment(f("Send Lena a contract", "a contract"));
    expect(settle(text, task(title), short)).toHaveLength(2);
    const [friday, monday] = [f("2026-12-11", "Friday"), f("2026-12-14", "Friday")];
    expect(settle(text, task(title, monday), commitment(title, friday))).toHaveLength(2);
  });

  it("keeps a call's time and the people on it", () => {
    const text = "Lena wants a pricing call on Monday at 3.";
    const [, setUp] = call(text) as [ToolProposal, ToolProposal];
    const timed: ToolProposal = {
      type: "meeting",
      target: null,
      fields: {
        title: f("Pricing call with Lena", text),
        date: f("2026-12-14", "Monday"),
        time: f("15:00", "at 3"),
        attendees: null,
      },
    };
    expect(settle(text, timed, setUp)).toEqual([timed, setUp]);
  });
});

describe("two things in one sentence", () => {
  // The model's cards are right in each, whether they quote their own words or the whole sentence.
  const rows: [string, (quote: (own: string) => string) => ToolProposal[]][] = [
    [
      "Their budget is frozen, but I told Lena we'd hold the price.",
      (q) => [note(f("Budget is frozen", q("Their budget is frozen")))],
    ],
    [
      "I told Maya we'd send the security docs, and she's out until Monday.",
      (q) => [
        commitment(f("Send the security docs", q("we'd send the security docs"))),
        note(f("Maya is out until Monday", q("she's out until Monday"))),
      ],
    ],
    [
      "Follow up with Dana on the pricing she saw Tuesday.",
      (q) => [task(f("Follow up with Dana on the pricing", q("Follow up with Dana")))],
    ],
    [
      "Send Maya the notes from the workshop we ran on Monday.",
      (q) => [task(f("Send Maya the workshop notes", q("Send Maya the notes")))],
    ],
    [
      "I promised Priya a call, and Sam starts on Monday.",
      (q) => [commitment(f("Call Priya", q("I promised Priya a call")))],
    ],
    [
      "They signed with a competitor for $40,000.",
      (q) => [note(f("Signed with a competitor for $40,000", q("signed with a competitor")))],
    ],
    [
      "Priya wants a pricing call Tuesday, and I booked a pricing call with Sam.",
      (q) => [
        task(f("Set up a pricing call with Priya", q("Priya wants a pricing call Tuesday"))),
        meeting(f("Pricing call with Sam", q("I booked a pricing call with Sam"))),
      ],
    ],
    [
      "Priya wants a pricing call and I booked a pricing call with Sam.",
      (q) => [
        task(f("Pricing call", q("Priya wants a pricing call"))),
        meeting(f("Pricing call", q("I booked a pricing call with Sam"))),
      ],
    ],
    [
      "I owe Lena a quote while Omar promised us a purchase order.",
      (q) => [
        task(f("Send Lena a quote", q("I owe Lena a quote"))),
        note(f("Omar promised a purchase order", q("Omar promised us a purchase order"))),
      ],
    ],
    [
      "I promised Lena a demo because legal is nervous about the contract.",
      (q) => [
        commitment(f("Give Lena a demo", q("I promised Lena a demo"))),
        note(f("Legal is nervous about the contract", q("legal is nervous about the contract"))),
      ],
    ],
    [
      "I met Lena Ortiz, their manager is out, and I told Omar we'd call back.",
      (q) => [contact("Lena Ortiz"), note(f("Their manager is out", q("their manager is out")))],
    ],
    [
      "The problem for their new head is Lena Ortiz leaving for Northgate on Friday.",
      (q) => [contact("Lena Ortiz"), note(f("Lena Ortiz is leaving", q("Lena Ortiz leaving")))],
    ],
    [
      "We settled with the insurer for 40,000, so the close date for the audit is January 20.",
      (q) => [note(f("Settled with the insurer for 40,000", q("settled with the insurer")))],
    ],
  ];

  it.each(rows)("changes nothing: %s", (text, cards) => {
    for (const quote of [(own: string) => own, () => text]) {
      const drafts = cards(quote);
      expect(settle(text, ...drafts)).toEqual(drafts);
      expect(settle(text, ...[...drafts].reverse())).toEqual([...drafts].reverse());
      const proposals = understood(text, drafts);
      expect(proposals.map(({ type }) => type)).toEqual(drafts.map(({ type }) => type));
      for (const { fields } of proposals) {
        expect(fields).not.toHaveProperty("dueDate");
        expect(fields).not.toHaveProperty("title.value", "manager is out");
      }
    }
  });
});

describe("an email that isn't one", () => {
  const heard =
    "Also, Ingrid Dalgaard's email changed to Ingrid Dalgaard at Pier Logistics. Example.";
  const cardOf = (text: string, email: Text) =>
    understood(text, [contact("Ingrid Dalgaard", { email })], "co_011")[0];

  it("heard: is never offered, and the card says so", () => {
    const card = cardOf(heard, f("Ingrid Dalgaard at Pier Logistics"));
    expect(card?.fields).not.toHaveProperty("email");
    expect(card?.riskFlags).toContainEqual({ kind: "unsupported", field: "email" });
  });

  it("writes out a spoken one", () => {
    const spoken = "ingrid dot dalgaard at pier dash logistics dot example";
    const card = cardOf(`Ingrid Dalgaard's email is ${spoken}.`, f(spoken));
    expect(card?.fields.email?.value).toBe("ingrid.dalgaard@pier-logistics.example");
    expect(card?.riskFlags.filter(({ field }) => field === "email")).toEqual([]);
  });
});
