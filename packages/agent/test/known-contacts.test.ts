// No card for what the CRM already holds (ADR-0071). Invented people only.
import type { EntityRef, UtteranceFinalV2 } from "@earshot/core";
import { buildLinkIndex } from "@earshot/understanding/link";
import { describe, expect, it, vi } from "vitest";
import { deviceModelCall } from "../src/browser";
import { LLM_MODELS } from "../src/extractor";
import { canonicalValue, heldContacts } from "../src/held";
import { withoutKnownContacts } from "../src/known-contacts";
import type { ToolProposal } from "../src/schema";
import { anthropicToolUse } from "../src/testing/scenarios";
import { understandTurn } from "../src/understand";

const PEOPLE = [
  {
    id: "erin",
    name: "Erin Vale",
    title: "Facilities Manager",
    email: "Erin.Vale@harbor.example",
    phone: "(312) 555-0142",
  },
  { id: "tomas", name: "Tomas Brandt", title: "Chief Operating Officer", email: null, phone: "" },
  { id: "ines", name: "Ines Duarte", title: "VP of Sales", email: null, phone: null },
  { id: "bare", name: "Osric Penn", title: null, email: null, phone: null },
  { id: "katherine", name: "Katherine Bell", title: "Controller", email: null, phone: null },
  { id: "catherine", name: "Catherine Bell", title: "Plant Manager", email: null, phone: null },
];
const PARENTS: Record<string, string> = { ines: "tidewater", catherine: "tidewater" };
const INDEX = buildLinkIndex([
  { id: "harbor", kind: "company", name: "Blue Harbor Analytics", aliases: ["Blue Harbor"] },
  { id: "tidewater", kind: "company", name: "Tidewater Biotech", aliases: ["Tidewater"] },
  {
    id: "harbor-deal",
    kind: "deal",
    name: "Blue Harbor Analytics - Site rollout",
    aliases: [],
    parentId: "harbor",
  },
  ...PEOPLE.map(
    ({ id, name }): EntityRef => ({
      id,
      kind: "contact",
      name,
      aliases: [],
      parentId: PARENTS[id] ?? "harbor",
    }),
  ),
]);

const said = (text: string): UtteranceFinalV2 => ({
  utteranceId: "01a1c6e5-0000-7000-8000-000000000001",
  text,
  confidence: 0.95,
  startMs: 0,
  endMs: 4_000,
  witness: "biased",
});
const CALL = { callTime: "2026-12-22T03:34:57.835Z", timeZone: "America/Los_Angeles" };
const session = { index: INDEX, focusEntityId: "harbor" as string | null, recent: [] };

type Fields = Partial<Record<"name" | "title" | "company" | "email" | "phone", string>>;
const contact = (fields: Fields, quotes: Fields = {}): ToolProposal => {
  const field = (key: keyof Fields) => {
    const value = fields[key];
    return value === undefined ? null : { value, quote: quotes[key] ?? value };
  };
  return {
    type: "contact",
    fields: {
      name: field("name") ?? { value: "", quote: "" },
      title: field("title"),
      company: field("company"),
      email: field("email"),
      phone: field("phone"),
    },
  } as ToolProposal;
};
type Earlier = Parameters<typeof withoutKnownContacts>[1]["earlier"];
async function left(
  text: string,
  drafts: readonly ToolProposal[],
  { focus = "harbor" as string | null, earlier = [] as Earlier } = {},
) {
  return withoutKnownContacts(drafts, {
    utterances: [said(text)],
    session: { ...session, focusEntityId: focus },
    ...CALL,
    held: await heldContacts("one-session", PEOPLE),
    earlier,
  });
}
const dropped = async (text: string, fields: Fields, options?: Parameters<typeof left>[2]) =>
  (await left(text, [contact(fields)], options)).length === 0;

describe("a contact card that repeats the CRM", () => {
  it("is dropped, however the title is written", async () => {
    for (const [name, title] of [
      ["Erin Vale", "facilities manager"],
      ["Erin Vale", "Facilities-Manager"],
      ["Tomas Brandt", "COO"],
      ["Tomas Brandt", "C.O.O."],
      ["Tomas Brandt", "chief operating officer"],
      ["Ines Duarte", "vice president of sales"],
      ["Ines Duarte", "V.P. of Sales"],
    ] as const) {
      const text = `${name}, their ${title}, says the pilot went well.`;
      expect(await dropped(text, { name, title }), title).toBe(true);
    }
  });

  it("is dropped with a company, an email, or a phone the CRM holds too", async () => {
    const name = "Erin Vale";
    for (const fields of [
      { name },
      { name, company: "Blue Harbor" },
      { name, email: "erin.vale@harbor.example" },
      { name, phone: "312 555 0142" },
      { name, phone: "+1 312-555-0142" },
      { name, title: "facilities manager", company: "Blue Harbor Analytics" },
    ]) {
      const text = `Met ${Object.values(fields).join(", ")} today.`;
      expect(await dropped(text, fields), text).toBe(true);
    }
  });

  it("is dropped when its title was heard faintly, but not when the name was", async () => {
    const text = "Erin Vale, their facilities manager, says hello.";
    const drafts = [contact({ name: "Erin Vale", title: "facilities manager" })];
    const heard = async (faint: string) => {
      const words = text.split(" ").map((word, at) => ({
        w: word,
        startMs: at * 300,
        endMs: at * 300 + 250,
        confidence: word.startsWith(faint) ? 0.4 : 0.95,
      }));
      return withoutKnownContacts(drafts, {
        utterances: [{ ...said(text), words }],
        session,
        ...CALL,
        held: await heldContacts("one-session", PEOPLE),
        earlier: [],
      });
    };
    expect(await heard("facilities")).toEqual([]);
    expect(await heard("Vale")).toEqual(drafts);
  });

  it("goes before the turn's other cards are linked, and leaves them alone", async () => {
    const text = "Blue Harbor pilot review. Erin Vale, their facilities manager, is happy.";
    const note: ToolProposal = {
      type: "note",
      target: { quote: "Blue Harbor", kind: "company", company: null },
      fields: { body: { value: "Happy with the pilot.", quote: "is happy" } },
    };
    const card = contact({ name: "Erin Vale", title: "facilities manager" });
    const kept = await left(text, [card, note]);
    expect(kept).toEqual([note]);
    const alone = (drafts: readonly ToolProposal[]) =>
      understandTurn(drafts, { utterances: [said(text)], session, ...CALL }).proposals.map(
        ({ type, target }) => [type, target.decision, target.entityId],
      );
    expect(alone(kept)).toEqual([["note", "linked", "harbor"]]);
  });
});

describe("a contact card that stays", () => {
  const stays = async (text: string, fields: Fields, options?: Parameters<typeof left>[2]) =>
    expect(await dropped(text, fields, options), text).toBe(false);

  it("has a new or different field", async () => {
    await stays("Erin Vale is now plant director.", { name: "Erin Vale", title: "plant director" });
    await stays("Erin Vale, facilities manager, is at ev@harbor.example.", {
      name: "Erin Vale",
      title: "facilities manager",
      email: "ev@harbor.example",
    });
    await stays("Erin Vale's number is 312 555 0199.", {
      name: "Erin Vale",
      phone: "312 555 0199",
    });
  });

  it("fills in what the CRM leaves empty", async () => {
    await stays("Osric Penn is their buyer.", { name: "Osric Penn", title: "buyer" });
    await stays("Tomas Brandt is at tomas@harbor.example.", {
      name: "Tomas Brandt",
      email: "tomas@harbor.example",
    });
    await stays("Tomas Brandt is on 312 555 0111.", {
      name: "Tomas Brandt",
      phone: "312 555 0111",
    });
  });

  it("is about someone new, or someone who moved company", async () => {
    await stays("Their IT lead is Wendell Okoro.", { name: "Wendell Okoro", title: "IT lead" });
    await stays("Erin Vale, facilities manager, is at Tidewater now.", {
      name: "Erin Vale",
      title: "facilities manager",
      company: "Tidewater",
    });
  });

  it("says only part of the name: the session may not hold everyone it fits", async () => {
    const card = { name: "Erin", title: "facilities manager" };
    const text = "Erin, their facilities manager, says hello.";
    const [link] = understandTurn([contact(card)], {
      utterances: [said(text)],
      session,
      ...CALL,
    }).proposals;
    expect(link?.target.entityId).toBe("erin");
    await stays(text, card);
  });

  it("spells the name another way", async () => {
    await stays("Eryn Vale is their facilities manager.", {
      name: "Eryn Vale",
      title: "facilities manager",
    });
  });

  it("says a job no title was read from, or one the rep didn't say", async () => {
    await stays("Erin Vale runs their facilities.", {
      name: "Erin Vale",
      title: "runs their facilities",
    });
    const card = contact(
      { name: "Tomas Brandt", title: "COO" },
      { title: "the new head of finance" },
    );
    expect(await left("Tomas Brandt is the new head of finance.", [card])).toEqual([card]);
  });

  it("puts back what an earlier card changes", async () => {
    const text = "Sorry, Erin Vale is still facilities manager.";
    const fields = { name: "Erin Vale", title: "facilities manager" };
    const card = understandTurn([contact(fields)], { utterances: [said(text)], session, ...CALL })
      .proposals[0];
    if (!card) throw new Error("expected a card");
    expect(await dropped(text, fields)).toBe(true);
    await stays(text, fields, { earlier: [card] });
    expect(await dropped(text, fields, { earlier: [{ ...card, type: "note" }] })).toBe(true);
  });
});

describe("people whose names sound alike", () => {
  it("are told apart by a title only one of them has", async () => {
    const text = (name: string, title: string) => `${name}, their ${title}, wants references.`;
    const card = { name: "Katherine Bell", title: "controller" };
    expect(await dropped(text(card.name, card.title), card)).toBe(true);
    const other = { name: "Katherine Bell", title: "plant manager" };
    expect(await dropped(text(other.name, other.title), other)).toBe(false);
  });

  it("stay when only a first name was said", async () => {
    expect(await dropped("Bell is their controller.", { name: "Bell", title: "controller" })).toBe(
      false,
    );
  });
});

describe("fingerprints", () => {
  it("hold no value, and differ by session and by person", async () => {
    const held = await heldContacts("a", PEOPLE);
    const text = JSON.stringify(held).toLowerCase();
    for (const value of ["facilities", "harbor.example", "555", "0142", "officer"]) {
      expect(text).not.toContain(value);
    }
    expect(held.contacts.erin?.title).toMatch(/^[0-9a-f]{24}$/);
    expect(held.contacts.bare).toEqual({});
    expect(held.contacts.tomas).not.toHaveProperty("phone");
    const other = await heldContacts("b", PEOPLE);
    expect(other.contacts.erin?.title).not.toBe(held.contacts.erin?.title);
    const twins = await heldContacts("a", [
      { id: "one", title: "Buyer" },
      { id: "two", title: "Buyer" },
    ]);
    expect(twins.contacts.one?.title).not.toBe(twins.contacts.two?.title);
  });

  it("compare a phone by its digits, and never one with an extension", () => {
    expect(canonicalValue("phone", "+1 (312) 555-0142")).toBe("3125550142");
    expect(canonicalValue("phone", "+44 20 7946 0142")).toBe("442079460142");
    expect(canonicalValue("phone", "312 555 0142 ext 9")).toBeNull();
    expect(canonicalValue("title", " ")).toBeNull();
    expect(canonicalValue("title", 7)).toBeNull();
  });
});

describe("the device's model call", () => {
  const drafts = [contact({ name: "Erin Vale", title: "facilities manager" })];
  const call = async (known: boolean) => {
    const llm = { provider: "anthropic" as const, model: LLM_MODELS.anthropic };
    const requests: string[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      requests.push(await new Request(url, init).text());
      return Response.json(anthropicToolUse({ proposals: drafts }, { input: 9, output: 9 }).body);
    });
    const held = await heldContacts("one-session", PEOPLE);
    const result = await deviceModelCall({
      sessionId: "session",
      turnId: "turn",
      utterances: [said("Erin Vale, their facilities manager, says hello.")],
      ...CALL,
      openAccount: null,
      llm,
      key: async () => "device-canary-for-this-call",
      signal: new AbortController().signal,
      fetch,
      ...(known ? { known: { held, session, earlier: [] } } : {}),
    });
    if (result.status !== "ok") throw new Error(result.error);
    return { sent: JSON.parse(result.draftJson).proposals, requests };
  };

  it("sends the edge no such card, and asks the model the same thing either way", async () => {
    const [without, withKnown] = [await call(false), await call(true)];
    expect(without.sent).toHaveLength(1);
    expect(withKnown.sent).toEqual([]);
    expect(withKnown.requests).toEqual(without.requests);
  });
});
