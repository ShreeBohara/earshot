// A note that names a company and no deal goes on the company, without a question (ADR-0075).
// Invented names only.
import type { EntityRef } from "@earshot/core";
import { buildLinkIndex } from "@earshot/understanding/link";
import { describe, expect, it } from "vitest";
import type { ToolProposal } from "../src/schema";
import { understandTurn } from "../src/understand";

const company = (id: string, name: string, aliases: string[] = []): EntityRef => ({
  id,
  kind: "company",
  name,
  aliases,
});
const child = (kind: "contact" | "deal", id: string, name: string, parentId: string) =>
  ({ id, kind, name, aliases: [], parentId }) satisfies EntityRef;

const INDEX = buildLinkIndex([
  company("harbor", "Blue Harbor Analytics", ["Blue Harbor"]),
  child("deal", "harbor-deal", "Blue Harbor Analytics - Site rollout", "harbor"),
  child("contact", "erin", "Erin Vale", "harbor"),
  company("foods", "Kestrel Foods", ["Kestrel"]),
  child("deal", "foods-deal", "Kestrel Foods - Annual plan", "foods"),
  company("labs", "Kestrel Labs", ["Kestrel"]),
]);

const quoted = (quote: string) => ({ value: quote, quote });
const contact = (name: string, companyName: string | null): ToolProposal => ({
  type: "contact",
  fields: {
    name: quoted(name),
    title: null,
    company: companyName === null ? null : quoted(companyName),
    email: null,
    phone: null,
  },
});
const on = (type: "note" | "task", quote: string, said: string, kind = "company") =>
  ({
    type,
    target: { quote, kind, company: null },
    fields: type === "note" ? { body: quoted(said) } : { title: quoted(said), dueDate: null },
  }) as ToolProposal;

/** The record the last card is on, or the linker's decision. The company's account is open. */
function read(
  text: string,
  drafts: readonly ToolProposal[],
  focusEntityId: string | null = "harbor",
  recent: readonly string[] = [],
) {
  const { proposals } = understandTurn(drafts, {
    utterances: [
      {
        utteranceId: "01a1c6e5-0000-7000-8000-000000000001",
        text,
        confidence: 0.95,
        startMs: 0,
        endMs: 4_000,
        witness: "biased",
      },
    ],
    session: { index: INDEX, focusEntityId, recent },
    callTime: "2026-12-22T03:34:57.835Z",
    timeZone: "America/Los_Angeles",
  });
  const target = proposals.at(-1)?.target;
  if (!target) throw new Error("expected a card");
  return target.decision === "linked" ? target.entityId : target.decision;
}

describe("a note on a company, beside a contact card", () => {
  const beside = contact("Priya Shah", "Blue Harbor");

  it("goes on the company, not to a question between it and its deal", () => {
    const text = "Met Priya Shah from Blue Harbor. They hired two buyers.";
    expect(read(text, [beside, on("note", "Blue Harbor", "They hired two buyers")])).toBe("harbor");
  });

  it("does so when the quote holds more than the name, after a card on its deal", () => {
    const text = "Met Priya Shah from Blue Harbor. Blue Harbor hired two buyers.";
    const note = on("note", "Blue Harbor hired two buyers", "hired two buyers");
    expect(read(text, [beside, note], null, ["harbor-deal"])).toBe("harbor");
  });

  it("asks when the words point to a deal", () => {
    for (const rest of [
      "They like the deal",
      "The renewal looks safe",
      "The pilot went well",
      "The rollout slipped",
    ]) {
      const text = `Met Priya Shah from Blue Harbor. ${rest}.`;
      expect(read(text, [beside, on("note", "Blue Harbor", rest)]), rest).toBe("ask");
    }
  });

  it("asks when another card of the turn names a deal", () => {
    const text = "Met Priya Shah from Blue Harbor, big one there. They hired two buyers.";
    const other = {
      type: "task",
      target: { quote: "big one there", kind: "deal", company: null },
      fields: { title: quoted("big one there"), dueDate: null },
    } as ToolProposal;
    const drafts = [beside, other, on("note", "Blue Harbor", "They hired two buyers")];
    expect(read(text, drafts)).toBe("ask");
  });

  it("asks when two companies fit", () => {
    const text = "Met Priya Shah from Kestrel. They hired two buyers.";
    const drafts = [
      contact("Priya Shah", "Kestrel"),
      on("note", "Kestrel", "They hired two buyers"),
    ];
    expect(read(text, drafts, null)).toBe("ask");
  });

  it("leaves every other card as it was", () => {
    const text = "Met Priya Shah from Blue Harbor. Send them the forms.";
    expect(read(text, [beside, on("task", "Blue Harbor", "Send them the forms")])).toBe("ask");
  });
});
