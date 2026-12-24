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
  // Three who sound alike, so even with their account open the link is marked uncertain. Two share
  // a switchboard.
  {
    id: "katherine",
    name: "Katherine Bell",
    title: "Controller",
    email: null,
    phone: "312 555 0177",
  },
  { id: "kathryn", name: "Kathryn Bell", title: "Buyer", email: null, phone: "312 555 0177" },
  { id: "catherine", name: "Catherine Bell", title: "Plant Manager", email: null, phone: null },
];
const PARENTS: Record<string, string> = {
  ines: "tidewater",
  catherine: "tidewater",
  kathryn: "tidewater",
};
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

  it("is dropped when the title is said the other way round", async () => {
    for (const [name, title] of [
      ["Ines Duarte", "sales vice president"],
      ["Ines Duarte", "sales VP"],
    ] as const) {
      expect(await dropped(`${name}, their ${title}, called.`, { name, title }), title).toBe(true);
    }
  });

  it("is dropped when more than the name is quoted", async () => {
    const text = "Blue Harbor in Denver. Erin Vale runs their facilities and wants a second site.";
    const fields = { name: "Erin Vale", title: "facilities manager", company: "Blue Harbor" };
    const quotes = {
      name: "Erin Vale runs their facilities",
      title: "runs their facilities",
      company: "Blue Harbor in Denver",
    };
    expect(await left(text, [contact(fields, quotes)], { focus: null })).toEqual([]);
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

describe("a company quoted loosely", () => {
  const FIELDS = { name: "Erin Vale", title: "facilities manager", company: "Blue Harbor" };
  const kept = async (text: string, company: string, more: Fields = {}) => {
    const draft = contact({ ...FIELDS, ...more }, { company });
    return (await left(text, [draft])).length > 0;
  };

  it("is still the person's own, so the card goes", async () => {
    const text =
      "Blue Harbor in Denver, spelled B L U E. Their facilities manager, Erin Vale, came.";
    for (const quote of [
      "Blue Harbor in Denver",
      "Blue Harbor in Denver, spelled B L U E",
      "Their",
      "Their facilities manager",
      "Their facilities manager, Erin Vale",
    ]) {
      expect(await kept(text, quote), quote).toBe(false);
    }
  });

  it("may be its short name, with the CRM's full one on the card", async () => {
    const text = "Met Erin Vale, facilities manager at Blue Harbor.";
    expect(await kept(text, "Blue Harbor", { company: "Blue Harbor Analytics" })).toBe(false);
  });

  it("keeps a card that says something new", async () => {
    const text = "Blue Harbor in Denver. Their plant director, Erin Vale, came.";
    expect(await kept(text, "Blue Harbor in Denver", { title: "plant director" })).toBe(true);
    const email = "Blue Harbor in Denver. Their facilities manager, Erin Vale, is at ev@h.example.";
    expect(await kept(email, "Their", { email: "ev@h.example" })).toBe(true);
  });

  it("keeps the card when the words may name a new employer", async () => {
    for (const [text, quote] of [
      // One the session doesn't hold, and one it does.
      ["Blue Harbor called. Erin Vale, facilities manager, is at Quillmark.", "Quillmark"],
      ["Blue Harbor called. Erin Vale, facilities manager, is at quillmark.", "at quillmark"],
      ["Blue Harbor and Tidewater met. Their facilities manager, Erin Vale, came.", "Their"],
      ["Erin Vale, facilities manager, is with Tidewater in Reno.", "Tidewater in Reno"],
      ["Blue Harbor called. Their Quillmark facilities manager is Erin Vale.", "Their Quillmark"],
      // A new employer the session doesn't hold, outside the quote and with no word for a change.
      [
        "Blue Harbor renewed. Their facilities manager, Erin Vale, accepted a role at Quillmark.",
        "Their",
      ],
      [
        "Blue Harbor in Denver. Erin Vale, facilities manager, goes to Quillmark.",
        "Blue Harbor in Denver",
      ],
      // The person's own company isn't named at all.
      ["Quillmark called. Their facilities manager, Erin Vale, came.", "Their"],
      // Words for a change, anywhere in the turn.
      [
        "Erin Vale, facilities manager, left Blue Harbor for Quillmark.",
        "Blue Harbor for Quillmark",
      ],
      ["Blue Harbor in Denver. Erin Vale was their facilities manager, not any more.", "their"],
      ["Erin Vale, former facilities manager at Blue Harbor in Denver.", "Blue Harbor in Denver"],
    ] as const) {
      expect(await kept(text, quote), text).toBe(true);
    }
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

  it("says a title the rep didn't", async () => {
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

describe("a job described, not named", () => {
  const card = (name: string, quote: string, more: Fields = {}, title = quote) =>
    contact({ name, title, ...more }, { title: quote });

  it("is no title when the CRM has one, so a card with nothing else isn't made", async () => {
    for (const job of [
      "runs their facilities",
      "who runs their facilities",
      "handles procurement",
      "looks after the plant",
      "is in charge of the plant",
    ]) {
      const text = `Erin Vale, ${job}, and is happy.`;
      expect(await left(text, [card("Erin Vale", job)]), job).toEqual([]);
    }
  });

  it("isn't one either when the model writes it as a title, or quotes the name with it", async () => {
    const text = "Erin Vale, who runs their facilities, is happy.";
    const quote = "runs their facilities";
    expect(await left(text, [card("Erin Vale", quote, {}, "Facilities manager")])).toEqual([]);
    expect(await left(text, [card("Erin Vale", `Erin Vale, who ${quote}`)])).toEqual([]);
  });

  it("is left off a card that says something else new, which stays", async () => {
    const text = "Erin Vale, who runs their facilities, is at ev@harbor.example.";
    const email = { email: "ev@harbor.example" };
    expect(await left(text, [card("Erin Vale", "runs their facilities", email)])).toEqual([
      contact({ name: "Erin Vale", ...email }),
    ]);
  });

  it("stays when the turn says something changed", async () => {
    for (const [text, job] of [
      ["Erin Vale runs their supply chain now, not facilities.", "runs their supply chain"],
      ["Erin Vale took over and runs their supply chain.", "runs their supply chain"],
      ["Erin Vale moved to the plant and handles procurement.", "handles procurement"],
      ["Erin Vale was promoted. She leads procurement.", "leads procurement"],
      ["Erin Vale leads procurement. Please update that.", "leads procurement"],
    ] as const) {
      const draft = card("Erin Vale", job);
      expect(await left(text, [draft]), text).toEqual([draft]);
    }
  });

  it("stays for a new person, and when the CRM has no title", async () => {
    for (const name of ["Wendell Okoro", "Osric Penn"]) {
      const draft = card(name, "runs their facilities");
      expect(await left(`${name} runs their facilities.`, [draft]), name).toEqual([draft]);
    }
  });

  it("stays in doubt: a sound-alike, another company, an earlier card, or another verb", async () => {
    const kept = async (text: string, draft: ToolProposal, earlier: Earlier = []) =>
      expect(await left(text, [draft], { earlier }), text).toEqual([draft]);
    const job = "runs their facilities";
    await kept(`Katherine Bell ${job}.`, card("Katherine Bell", job));
    await kept(`Erin Vale ${job} at Tidewater.`, card("Erin Vale", job, { company: "Tidewater" }));
    await kept("Erin Vale owns the rollout.", card("Erin Vale", "owns the rollout"));
    const text = `Erin Vale ${job}.`;
    const [before] = understandTurn([contact({ name: "Erin Vale" })], {
      utterances: [said(text)],
      session,
      ...CALL,
    }).proposals;
    if (!before) throw new Error("expected a card");
    await kept(text, card("Erin Vale", job), [before]);
  });

  it("never mistakes a title for one", async () => {
    for (const title of ["head of finance", "lead engineer", "managing director", "sales lead"]) {
      const draft = card("Erin Vale", title);
      expect(await left(`Erin Vale is their ${title}.`, [draft]), title).toEqual([draft]);
    }
  });

  it("no longer makes the note beside it a question", async () => {
    const text = "Blue Harbor pilot review. Erin Vale, who runs their facilities, is happy.";
    const note: ToolProposal = {
      type: "note",
      target: { quote: "Blue Harbor", kind: "company", company: null },
      fields: { body: { value: "Happy with the pilot.", quote: "is happy" } },
    };
    const drafts = [card("Erin Vale", "runs their facilities", { company: "Blue Harbor" }), note];
    expect(await left(text, drafts)).toEqual([note]);
  });
});

describe("people whose names sound alike", () => {
  it("are told apart by a title only one of them has", async () => {
    const text = (name: string, title: string) => `${name}, their ${title}, wants references.`;
    const card = { name: "Katherine Bell", title: "controller" };
    expect(await dropped(text(card.name, card.title), card)).toBe(true);
    const link = understandTurn([contact(card)], {
      utterances: [said(text(card.name, card.title))],
      session,
      ...CALL,
    }).proposals[0];
    expect(link?.riskFlags).toEqual([{ kind: "link_uncertain", field: "target" }]);
    const other = { name: "Katherine Bell", title: "plant manager" };
    expect(await dropped(text(other.name, other.title), other)).toBe(false);
  });

  it("stay when what was said fits two of them", async () => {
    const phone = { name: "Katherine Bell", phone: "312 555 0177" };
    expect(await dropped("Katherine Bell is on 312 555 0177.", phone)).toBe(false);
    expect(await dropped("Met Katherine Bell.", { name: "Katherine Bell" })).toBe(false);
  });

  it("stay when only a last name was said", async () => {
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
