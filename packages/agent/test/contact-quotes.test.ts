// A contact's name and company, quoted alone (ADR-0071), and a pilot's terms (ADR-0078). Invented
// names only.
import type { UtteranceFinalV2 } from "@earshot/core";
import { buildLinkIndex } from "@earshot/understanding/link";
import { describe, expect, it } from "vitest";
import { withNamesAlone } from "../src/contact-quotes";
import { canonicalValue } from "../src/held";
import type { ToolProposal } from "../src/schema";
import { understandTurn } from "../src/understand";

const person = (id: string, name: string, parentId: string) => ({
  id,
  kind: "contact" as const,
  name,
  aliases: [],
  parentId,
});
const index = buildLinkIndex([
  { id: "harbor", kind: "company", name: "Blue Harbor Analytics", aliases: ["Blue Harbor"] },
  { id: "tidewater", kind: "company", name: "Tidewater Biotech", aliases: ["Tidewater"] },
  person("erin", "Erin Vale", "harbor"),
  person("other-erin", "Erin Vale", "tidewater"),
]);
const said = (text: string): UtteranceFinalV2 => ({
  utteranceId: "01a1c6e5-0000-7000-8000-000000000001",
  text,
  confidence: 0.95,
  startMs: 0,
  endMs: 4_000,
  witness: "biased",
});
type Quoted = readonly [value: string, quote: string];
const contact = (name: Quoted, company: Quoted | null = null) => ({
  type: "contact" as const,
  fields: {
    name: { value: name[0], quote: name[1] },
    title: null,
    company: company && { value: company[0], quote: company[1] },
    email: null,
    phone: null,
  },
});
const cards = (text: string, ...drafts: ToolProposal[]) =>
  understandTurn(drafts, {
    utterances: [said(text)],
    session: { index, focusEntityId: null, recent: [] },
    callTime: "2026-12-08T19:05:00.000Z",
    timeZone: "America/New_York",
  }).proposals;

describe("a contact quoted with more than their name", () => {
  it("is the person the CRM holds at that company, never a new one", () => {
    const text = "Blue Harbor in Denver. Erin Vale runs the floor and wants a second site.";
    for (const quote of ["Erin Vale runs the floor", "Erin Vale", "Denver. Erin Vale runs"]) {
      for (const company of ["Blue Harbor", "Blue Harbor in Denver"]) {
        const [card] = cards(text, contact(["Erin Vale", quote], ["Blue Harbor", company]));
        expect(card?.target, `${quote} / ${company}`).toMatchObject({
          decision: "linked",
          entityId: "erin",
        });
      }
    }
  });

  it("asks which one, and offers no new one, when the company isn't said", () => {
    const [card] = cards("Erin Vale runs the floor.", contact(["Erin Vale", "Erin Vale runs"]));
    expect(card?.target.decision).toBe("ask");
  });

  const quotes = (text: string, name: Quoted, company: Quoted | null = null) => {
    const { fields } = withNamesAlone(contact(name, company), [said(text)]);
    return [fields.name.quote, fields.company?.quote];
  };

  it.each([
    ["Their CFO Erin Vale called", "Erin Vale"],
    ["Erin Vale's team called", "Erin Vale"],
    // Part of a longer name, so perhaps somebody else.
    ["Erin Vale Brandt called", "Erin Vale Brandt called"],
    ["Rose Erin Vale called", "Rose Erin Vale called"],
    ["Erin Valentine called", "Erin Valentine called"],
  ])("reads “%s” as “%s”", (quote, alone) => {
    expect(quotes(`${quote}.`, ["Erin Vale", quote])[0]).toBe(alone);
  });

  it("leaves a company's quote whole when the person may have moved", () => {
    for (const quote of [
      "from Blue Harbor to Quillmark",
      "left Blue Harbor",
      "Blue Harbor Marine",
    ]) {
      const text = `Erin Vale, ${quote}.`;
      expect(quotes(text, ["Erin Vale", "Erin Vale"], ["Blue Harbor", quote])[1]).toBe(quote);
    }
  });
});

describe("a title said the other way round", () => {
  const same = (a: string, b: string) => canonicalValue("title", a) === canonicalValue("title", b);

  it.each([
    ["Director of Procurement", "procurement director"],
    ["Senior Director of Procurement", "senior procurement director"],
    ["Head of IT", "IT head"],
    ["VP of Sales and Marketing", "sales and marketing vice president"],
  ])("%s is %s", (a, b) => {
    expect(same(a, b)).toBe(true);
  });

  it.each([
    ["Assistant to the Director of Procurement", "procurement director"],
    ["Assistant to the Director", "director assistant"],
    ["Assistant Director of Procurement", "procurement director"],
    ["Manager of Products", "product manager"],
    ["Chief of Staff", "staff chief"],
    ["Director of Procurement", "procurement manager"],
    ["Senior Director of Procurement", "procurement director"],
    ["Director of the Office of Research", "research director"],
  ])("%s isn't %s", (a, b) => {
    expect(same(a, b)).toBe(false);
  });
});

describe("a pilot's price and length", () => {
  const text = "Good call. The Tidewater pilot covers six sites for sixty days at eight thousand.";

  it("become a note on the company when nothing else was made of the turn", () => {
    expect(cards(text)).toMatchObject([
      {
        type: "note",
        target: { decision: "linked", entityId: "tidewater" },
        fields: { body: { value: text.replace("Good call. ", "") } },
      },
    ]);
  });

  it("stay as the model put them when it made a card", () => {
    const body = { value: "They're ready.", quote: "Good call" };
    const own: ToolProposal = { type: "note", target: null, fields: { body } };
    expect(cards(text, own).map(({ fields }) => fields.body?.value)).toEqual(["They're ready."]);
  });

  it.each([
    "The Tidewater pilot runs for sixty days.",
    "The Tidewater pilot costs eight thousand dollars.",
    "Is the Tidewater pilot sixty days at eight thousand dollars?",
    "The Tidewater pilot is still sixty days at eight thousand dollars.",
    "If the Tidewater pilot runs sixty days at eight thousand dollars, they'd look at it.",
    "The Tidewater pilot isn't sixty days at eight thousand dollars.",
    "They have eight thousand sites and sixty days.",
  ])("make no note: %s", (words) => {
    expect(cards(words)).toEqual([]);
  });
});
