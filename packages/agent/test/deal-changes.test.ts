// A deal update holds only what its words say of the deal (ADR-0077). Invented names only.
import type { UtteranceFinalV2 } from "@earshot/core";
import { buildLinkIndex } from "@earshot/understanding/link";
import { describe, expect, it } from "vitest";
import type { ToolProposal } from "../src/schema";
import { understandTurn } from "../src/understand";

const index = buildLinkIndex([
  { id: "harbor", kind: "company", name: "Blue Harbor Analytics", aliases: ["Blue Harbor"] },
  {
    id: "harbor-expansion",
    kind: "deal",
    name: "Blue Harbor Analytics - Expansion",
    aliases: [],
    parentId: "harbor",
  },
  { id: "maple", kind: "company", name: "Maple Court Dental", aliases: ["Maple Court"] },
  {
    id: "maple-pilot",
    kind: "deal",
    name: "Maple Court Dental - Pilot program",
    aliases: [],
    parentId: "maple",
  },
]);
const said = (text: string): UtteranceFinalV2 => ({
  utteranceId: "01a1c6e5-0000-7000-8000-000000000001",
  text,
  confidence: 0.95,
  startMs: 0,
  endMs: 4_000,
  witness: "biased",
});
type Deal = Extract<ToolProposal, { type: "deal_update" }>;
const deal = (quote: string | null, fields: Partial<Deal["fields"]>): Deal => ({
  type: "deal_update",
  target: quote === null ? null : { quote, kind: "deal", company: null },
  fields: { stage: null, amount: null, closeDate: null, ...fields },
});
const cards = (text: string, ...drafts: ToolProposal[]) =>
  understandTurn(drafts, {
    utterances: [said(text)],
    session: { index, focusEntityId: null, recent: [] },
    callTime: "2026-12-08T19:05:00.000Z",
    timeZone: "America/New_York",
  }).proposals;
const forty = { amount: { value: 40_000, quote: "forty thousand" } };

describe("a sum that's one part of the price", () => {
  const text = "Blue Harbor will do it in two steps. Phase one is forty thousand.";

  it("is a note on the company, in the rep's words, not the deal's amount", () => {
    const [note, ...others] = cards(text, deal("Blue Harbor", forty));
    expect(others).toEqual([]);
    expect(note).toMatchObject({
      type: "note",
      target: { decision: "linked", entityId: "harbor" },
      fields: { body: { value: "Phase one is forty thousand." } },
    });
  });

  it("is the same when the model quotes the whole sentence, or writes another number", () => {
    const quote = "Phase one is forty thousand.";
    for (const value of [40_000, 4_000]) {
      const made = cards(text, deal("Blue Harbor", { amount: { value, quote } }));
      expect(made.map(({ type }) => type)).toEqual(["note"]);
    }
  });

  it("leaves the deal's other changes on their card", () => {
    const both = "Move the Blue Harbor expansion to contract sent. Phase one is forty thousand.";
    const stage = { value: "Contract sent", quote: "contract sent" };
    const [update, note] = cards(both, deal("Blue Harbor expansion", { stage, ...forty }));
    expect(update).toMatchObject({
      type: "deal_update",
      fields: { stage: { value: "Contract sent" } },
    });
    expect(update?.fields.amount).toBeUndefined();
    expect(note?.type).toBe("note");
  });

  it("adds no second note when the model made one with the sum in it", () => {
    const body = { value: "Phase one is $40,000.", quote: "Phase one is forty thousand" };
    const own: ToolProposal = { type: "note", target: null, fields: { body } };
    const made = cards(text, own, deal("Blue Harbor", forty));
    expect(made.map(({ type, fields }) => [type, fields.body?.value])).toEqual([
      ["note", "Phase one is $40,000."],
    ]);
  });

  it("is a question when the words leave it open", () => {
    const [update, ...others] = cards(
      "Blue Harbor will pay forty thousand now, and the rest in March.",
      deal("Blue Harbor", forty),
    );
    expect(others).toEqual([]);
    expect(update).toMatchObject({
      type: "deal_update",
      fields: { amount: { value: 40_000, norm: { readings: [40_000] } } },
    });
    expect(update?.riskFlags).toContainEqual({ kind: "ambiguous_value", field: "amount" });
  });

  it("is a pilot's price beside a bigger deal, and the whole price of a deal that is a pilot", () => {
    const pilot = (name: string) =>
      cards(`The ${name} pilot is forty thousand.`, deal(name, forty)).map(({ type }) => type);
    expect(pilot("Blue Harbor")).toEqual(["note"]);
    expect(pilot("Maple Court")).toEqual(["deal_update"]);
  });
});

it("the price of phase two is the whole price of a deal called that", () => {
  const phases = buildLinkIndex([
    { id: "quill", kind: "company", name: "Quill Dental", aliases: [] },
    { id: "two", kind: "deal", name: "Quill Dental - Phase 2", aliases: [], parentId: "quill" },
  ]);
  const text = "Quill Dental approved phase two at forty thousand.";
  const { proposals } = understandTurn([deal("Quill Dental", forty)], {
    utterances: [said(text)],
    session: { index: phases, focusEntityId: null, recent: [] },
    callTime: "2026-12-08T19:05:00.000Z",
    timeZone: "America/New_York",
  });
  expect(proposals).toMatchObject([
    { type: "deal_update", target: { entityId: "two" }, fields: { amount: { value: 40_000 } } },
  ]);
  expect(proposals[0]?.riskFlags.map(({ kind }) => kind)).not.toContain("ambiguous_value");
});

it("a deal's whole price changes it, with no question", () => {
  for (const text of [
    "Blue Harbor agreed to forty thousand for next year.",
    "The first phase went well, so bump the Blue Harbor deal to forty thousand.",
    "Blue Harbor will convert the trial to a paid plan at forty thousand.",
    "Blue Harbor is paying the full forty thousand up front.",
  ]) {
    const [update] = cards(text, deal("Blue Harbor", forty));
    expect(update).toMatchObject({ type: "deal_update", fields: { amount: { value: 40_000 } } });
    expect(update?.riskFlags.map(({ kind }) => kind)).not.toContain("ambiguous_value");
  }
});

describe("a stage nobody said", () => {
  const made = (text: string, quote: string, value = "Closed won", fields: object = forty) =>
    cards(text, deal("Blue Harbor", { stage: { value, quote }, ...fields }))[0];

  it("is left out, and the rest of the card stands", () => {
    const text = "Blue Harbor gave us the green light at forty thousand.";
    const update = made(text, "gave us the green light");
    expect(update?.fields).toMatchObject({ amount: { value: 40_000 } });
    expect(update?.fields.stage).toBeUndefined();
    expect(update?.riskFlags.map(({ kind }) => kind)).not.toContain("ambiguous_value");
  });

  it.each([
    ["Blue Harbor signed at forty thousand.", "signed", "Closed won"],
    ["Blue Harbor, market closed one at forty thousand.", "market closed one", "Closed won"],
    ["Blue Harbor, contact sent at forty thousand.", "contact sent", "Contract sent"],
    ["Blue Harbor isn't going ahead at forty thousand.", "isn't going ahead", "Closed lost"],
  ])("is asked about when a word may mean it: %s", (text, quote, stage) => {
    const update = made(text, quote, stage);
    expect(update?.fields.stage?.value).toBe(stage);
    expect(update?.riskFlags).toContainEqual({ kind: "ambiguous_value", field: "stage" });
  });

  it("is asked about when the card says nothing else, so the news isn't lost", () => {
    const update = made(
      "Blue Harbor gave us the green light.",
      "gave us the green light",
      undefined,
      {},
    );
    expect(update?.riskFlags).toContainEqual({ kind: "ambiguous_value", field: "stage" });
  });
});
