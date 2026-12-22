// Cards of the wrong kind, put right where the words settle it (ADR-0067). The sentences under
// "heard" are what Deepgram heard in the first eight scripts on real providers, with the card the
// model made of each; the rest are the wordings beside them that must stay as they are.
import type { UtteranceFinalV2 } from "@earshot/core";
import { companies, contacts, deals } from "@earshot/demo-crm";
import { buildLinkIndex } from "@earshot/understanding/link";
import { tierOf } from "@earshot/understanding/tiers";
import { describe, expect, it } from "vitest";
import { settleKinds, spokenDealValues } from "../src/kinds";
import type { ToolField, ToolProposal } from "../src/schema";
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
const settle = (text: string, ...drafts: ToolProposal[]) => settleKinds(drafts, said(text));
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
const dueOf = (draft: ToolProposal | undefined) =>
  (draft?.fields as { dueDate?: ToolField | null } | undefined)?.dueDate;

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
    "I assured Lena Ortiz we would keep the old portal running.",
  ])("%s", (text) => {
    expect(settle(text, note(f(text)))).toMatchObject([{ type: "commitment" }]);
  });

  it.each([
    "I told Lena Ortiz we'd already shipped the units.",
    "I told Lena Ortiz we wouldn't match that price.",
    "I told Lena Ortiz we'd need legal to look at it.",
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

  it("a wanted call is the task, and an agreed one the meeting", () => {
    const wanted = "Lena wants a pricing call on Monday.";
    const agreed = "Lena agreed to a pricing call on Monday.";
    const both = (text: string) => [
      meeting(f("Pricing call with Lena", text), f("2026-12-14", "Monday")),
      task(f("Set up a pricing call with Lena", text)),
    ];
    expect(settle(wanted, ...both(wanted))).toMatchObject([
      { type: "task", fields: { dueDate: { value: "2026-12-14" } } },
    ]);
    expect(settle(agreed, ...both(agreed))).toMatchObject([{ type: "meeting" }]);
  });

  it("keeps two things said in one sentence, and one thing said in two", () => {
    const text = "Send Lena the contract, and I promised Omar a demo.";
    const two = [task(f("Send Lena the contract")), commitment(f("Give Omar a demo", text))];
    expect(settle(text, ...two)).toHaveLength(2);
    const apart = "I owe Lena a contract. I promised Lena a contract.";
    const each = [
      task(f("Send Lena a contract", "I owe Lena a contract")),
      commitment(f("Send Lena a contract", "I promised Lena a contract")),
    ];
    expect(settle(apart, ...each)).toHaveLength(2);
  });
});

describe("a job title left out", () => {
  const titleOf = (text: string, name: string) =>
    (settle(text, contact(name))[0]?.fields as { title?: ToolField | null } | undefined)?.title;

  it("heard: is read beside the name", () => {
    const text =
      "And the new procurement lead at Acme is Hiroshi Tanabe, He'll sign off on the order form.";
    expect(titleOf(text, "Hiroshi Tanabe")).toEqual(f("procurement lead"));
  });

  it.each([
    ["Their new head buyer is Lena Ortiz.", "head buyer"],
    ["Lena Ortiz is now their VP of finance.", "VP of finance"],
    ["Spoke with Lena Ortiz, their site manager, about the outage.", "site manager"],
  ])("%s", (text, title) => {
    expect(titleOf(text, "Lena Ortiz")).toEqual(f(title));
  });

  it.each([
    "Our main contact is Lena Ortiz.",
    "Lena Ortiz is the new controller on, um, at Northgate.",
    "The manager said Lena Ortiz is out this week.",
    "Their site manager is out, so call Lena Ortiz.",
  ])("makes none up: %s", (text) => {
    expect(titleOf(text, "Lena Ortiz")).toBeNull();
  });
});

describe("a due date left out", () => {
  it("heard: is the date the sentence ends on", () => {
    const text =
      "And I need to call Asia Khan over at Pier Logistics about their invoice dispute tomorrow.";
    const [card] = settle(text, task(f("Call Asia Khan", "call Asia Khan")));
    expect(dueOf(card)).toEqual(f("2026-12-11", "tomorrow"));
  });

  it.each([
    "Send Lena the notes from Monday.",
    "Send Lena the contract before their board meets on Monday.",
    "Send Lena the contract on Monday or Tuesday.",
    "Ask Lena on Monday about the outage and the invoice.",
    "Hold the price for Lena through Friday.",
    "Send Lena the contract on Monday. Scratch that, Tuesday.",
  ])("stays a question: %s", (text) => {
    expect(dueOf(settle(text, task(f("Do it", text.split(". ")[0])))[0])).toBeNull();
  });
});

describe("an amount or a close date in a note", () => {
  const heard =
    "Summit Ridge Medical, not Summit Ridge Capital. Their CFO, Yara Yilmaz, approved the starter plan at 22,000.";

  it("heard: is asked about, in place of the note that says no more", () => {
    const [question, ...rest] = understood(heard, [
      note(f("Yara Yilmaz approved the starter plan at 22,000", heard)),
    ]);
    expect(rest).toEqual([]);
    expect(question).toMatchObject({
      type: "deal_update",
      fields: { amount: { value: 22_000, norm: { readings: [22_000] } } },
    });
    if (question) expect(tierOf(question).tier).toBe("loud");
  });

  it("asks once about an amount and a close date from one sentence", () => {
    const text = "They agreed to the renewal at 30,000, and the close date is January 20.";
    const proposals = understood(text, [note(f(text))]);
    expect(proposals.map(({ fields }) => Object.keys(fields))).toEqual([["amount", "closeDate"]]);
  });

  it("keeps a note that says more, and leaves a deal update's amount alone", () => {
    const more = note(f("Legal is nervous about signing the renewal at 30,000", "at 30,000"));
    const text = "They signed the renewal at 30,000.";
    expect(understood(text, [more]).map(({ type }) => type)).toEqual(["note", "deal_update"]);
    const update: ToolProposal = {
      type: "deal_update",
      target: null,
      fields: { stage: null, amount: { value: 30_000, quote: "30,000" }, closeDate: null },
    };
    expect(understood(text, [update, note(f(text))])).toHaveLength(2);
  });

  it.each([
    "They'll only sign if the pilot is at 20,000.",
    "Lena wants it approved at 20,000.",
    "They approved a travel budget for 20,000.",
    "The first phase is 90,000 and the rest comes next year.",
    "They haven't agreed on 20,000.",
    "They approved it at 18,000. Sorry, 18,500.",
    "We might move the close date to January 20.",
  ])("reads none in: %s", (text) => {
    expect(spokenDealValues(said(text))).toEqual([]);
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
