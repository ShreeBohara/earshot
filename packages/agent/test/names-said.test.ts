// A proposal whose model named no record (ADR-0060): what the turn's own words may fill in, and,
// above all, when they must not. The understanding eval has no turn like these, so the risk of a
// wrong account is tested here.
import { type EntityRef, ProposalCreatedV2, type UtteranceFinalV2 } from "@earshot/core";
import { buildLinkIndex } from "@earshot/understanding/link";
import { describe, expect, it } from "vitest";
import { namesSaid } from "../src/names-said";
import type { ToolProposal } from "../src/schema";
import { DEMO_ENTITIES, DEMO_FOCUS_ID } from "../src/testing/scenarios";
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
  company("tidewater", "Tidewater Biotech", ["Tidewater"]),
  company("beacon", "Beacon"),
  child("contact", "kathryn", "Kathryn Moore", "harbor"),
  child("contact", "omar", "Omar Haddad", "harbor"),
  child("contact", "priya", "Priya Nair", "tidewater"),
  child("deal", "harbor-deal", "Blue Harbor Analytics - Site rollout", "harbor"),
  child("deal", "tide-renewal", "Tidewater Biotech - Renewal", "tidewater"),
  child("deal", "tide-expansion", "Tidewater Biotech - Expansion", "tidewater"),
]);

const said = (text: string): UtteranceFinalV2 => ({
  utteranceId: "01a1c6e5-0000-7000-8000-000000000001",
  text,
  confidence: 0.95,
  startMs: 0,
  endMs: 4_000,
  witness: "biased",
});

function targets(
  text: string,
  drafts: readonly ToolProposal[],
  focusEntityId: string | null,
  index = INDEX,
) {
  return understandTurn(drafts, {
    utterances: [said(text)],
    session: { index, focusEntityId, recent: [] },
    callTime: "2026-12-22T03:34:57.835Z",
    timeZone: "America/Los_Angeles",
  }).proposals.map((proposal) =>
    ProposalCreatedV2.parse({ proposalId: "01a1c6e5-0000-7000-8000-000000000002", ...proposal }),
  );
}
function target(text: string, draft: ToolProposal, focus: string | null = null) {
  const [proposal] = targets(text, [draft], focus);
  if (!proposal) throw new Error("expected a proposal");
  return {
    ...proposal.target,
    records: proposal.target.candidates.map(({ entityId }) => entityId),
    flags: proposal.riskFlags.flatMap(({ kind, field }) => (field === "target" ? [kind] : [])),
  };
}

type Target = Extract<ToolProposal, { type: "note" }>["target"];
const note = (text: string, target: Target = null): ToolProposal => ({
  type: "note",
  target,
  fields: { body: { value: text, quote: text } },
});
const stage = (quote: string): ToolProposal => ({
  type: "deal_update",
  target: null,
  fields: { stage: { value: "Closed won", quote }, amount: null, closeDate: null },
});
const promise = (text: string, counterpart: string): ToolProposal => ({
  type: "commitment",
  target: null,
  fields: {
    text: { value: text, quote: text },
    counterpart: { value: counterpart, quote: counterpart },
    dueDate: null,
  },
});

describe("a record named in the turn", () => {
  it("is used when it's the only one, and always marked", () => {
    const found = target(
      "Tidewater Biotech signed off on the pilot",
      note("signed off on the pilot"),
    );
    expect(found).toMatchObject({ decision: "linked", entityId: "tidewater", basis: "context" });
    expect(found.flags).toEqual(["link_uncertain"]);
  });

  it("is a question when several fit", () => {
    const found = target("Kathryn Moore and Priya Nair want a demo", note("want a demo"));
    expect(found).toMatchObject({ decision: "ask", entityId: null });
    expect(found.records).toEqual(["kathryn", "priya"]);
    expect(found.flags).toEqual(["ambiguous_target"]);
  });

  it("takes the person over their company", () => {
    const found = target("Blue Harbor: Omar Haddad wants a demo", note("wants a demo"));
    expect(found).toMatchObject({ decision: "linked", entityId: "omar" });
  });

  it("gives a deal update the company's only deal, and asks between two", () => {
    expect(target("Blue Harbor is closed won", stage("closed won"))).toMatchObject({
      decision: "linked",
      entityId: "harbor-deal",
    });
    const two = target("Tidewater is closed won", stage("closed won"));
    expect(two.decision).toBe("ask");
    expect(two.records.sort()).toEqual(["tide-expansion", "tide-renewal"]);
  });

  it("comes from the turn's other proposals too", () => {
    const text = "Priya Nair is in. Send the order form.";
    const [, task] = targets(
      text,
      [
        {
          type: "note",
          target: { quote: "Priya Nair", kind: "contact", company: null },
          fields: { body: { value: "Priya Nair is in", quote: "Priya Nair is in" } },
        },
        {
          type: "task",
          target: null,
          fields: {
            title: { value: "Send the order form", quote: "Send the order form" },
            dueDate: null,
          },
        },
      ],
      null,
    );
    expect(task?.target).toMatchObject({ decision: "linked", entityId: "priya" });
  });
});

describe("with an account open", () => {
  it("never moves a card to another account silently: it asks", () => {
    const text = "They're leaving Tidewater Biotech for us";
    const found = target(text, note(text), "harbor");
    expect(found.decision).toBe("ask");
    expect(found.records).toEqual(["tidewater", "harbor"]);
  });

  it("takes the account's own person over the account", () => {
    const text = "Kathryn Moore wants a demo";
    expect(target(text, note(text), "harbor")).toMatchObject({
      decision: "linked",
      entityId: "kathryn",
    });
  });

  it("keeps the account when two of its people are named", () => {
    const text = "Kathryn Moore and Omar Haddad want a demo";
    const found = target(text, note(text), "harbor");
    expect(found).toMatchObject({ decision: "linked", entityId: "harbor", basis: "focus" });
    expect(found.flags).toEqual(["implied_target"]);
  });

  it("keeps the account when it's the one named, though a deal shares its name", () => {
    const text = "Blue Harbor Analytics wants a demo";
    expect(target(text, note(text), "harbor")).toMatchObject({
      decision: "linked",
      entityId: "harbor",
    });
  });

  it("still implies the account when nobody is named", () => {
    for (const text of ["Support tickets have dropped", "the beacon project is on track"]) {
      expect(target(text, note(text), "harbor")).toMatchObject({
        entityId: "harbor",
        basis: "focus",
      });
    }
  });
});

describe("a name the CRM only holds sound-alikes of", () => {
  // Donna Lee and Dana Li are in the demo CRM, and Dana Lee isn't.
  const text = "Met Dana Lee. The pilot starts Monday.";
  const drafts: ToolProposal[] = [
    note("Met Dana Lee", { quote: "Dana Lee", kind: "contact", company: null }),
    note("The pilot starts Monday"),
  ];
  const second = (focusEntityId: string | null) =>
    targets(text, drafts, focusEntityId, buildLinkIndex(DEMO_ENTITIES))[1]?.target;

  it("doesn't take another card from the open account", () => {
    expect(second(DEMO_FOCUS_ID)).toMatchObject({ entityId: DEMO_FOCUS_ID, basis: "focus" });
  });

  it("is still better than no record when no account is open", () => {
    expect(second(null)?.decision).toBe("ask");
  });
});

describe("a name both a company and a person have", () => {
  const index = buildLinkIndex([
    company("harbor", "Blue Harbor Analytics"),
    company("marlowe", "Avery Marlowe"),
    child("contact", "avery", "Avery Marlowe", "harbor"),
    company("own", "Sasha Lindqvist"),
    child("contact", "sasha", "Sasha Lindqvist", "own"),
  ]);
  const asked = (text: string, draft: ToolProposal, focus: string | null = null) => {
    const found = targets(text, [draft], focus, index)[0]?.target;
    return [found?.decision, found?.candidates.flatMap(({ entityId }) => entityId ?? []).sort()];
  };

  it("is a question, since the words don't say which", () => {
    const text = "Avery Marlowe wants a demo";
    expect(asked(text, note(text))).toEqual(["ask", ["avery", "marlowe"]]);
    expect(asked(text, note(text), "marlowe")).toEqual(["ask", ["avery", "marlowe"]]);
    expect(asked(text, promise(text, "Avery Marlowe"))).toEqual(["ask", ["avery", "marlowe"]]);
  });

  it("is one even when the person works there", () => {
    const text = "Sasha Lindqvist wants a demo";
    expect(asked(text, note(text))).toEqual(["ask", ["own", "sasha"]]);
  });
});

describe("the name a promise carries", () => {
  it("wins over the open account, wherever the person works", () => {
    const text = "I promised Priya Nair a quote";
    expect(target(text, promise(text, "Priya Nair"), "harbor")).toMatchObject({
      decision: "linked",
      entityId: "priya",
    });
  });

  it("is found by sound when it's spelled otherwise", () => {
    const text = "I promised Katherine Moore a quote";
    expect(target(text, promise(text, "Katherine Moore"))).toMatchObject({
      decision: "linked",
      entityId: "kathryn",
    });
  });

  it("is ignored when it names nobody: a pronoun, a role, or a stranger", () => {
    for (const who of ["them", "their CFO", "Zebulon Quist"]) {
      const text = `I promised ${who} a quote`;
      expect(target(text, promise(text, who)).decision).toBe("none");
      expect(target(text, promise(text, who), "harbor")).toMatchObject({
        entityId: "harbor",
        basis: "focus",
      });
    }
  });
});

describe("a target whose quote says more than a name", () => {
  const index = buildLinkIndex([
    company("harbor", "Blue Harbor Analytics", ["Blue Harbor"]),
    child("contact", "omar", "Omar Haddad", "harbor"),
    child("deal", "harbor-deal", "Blue Harbor Analytics - Site rollout", "harbor"),
    company("tidewater", "Tidewater Biotech", ["Tidewater"]),
    company("tidewatch", "Tidewatch Group", ["Tidewatch"]),
    company("lumen", "Lumen Foundry"),
    company("lumin", "Lumin Foundry"),
  ]);
  const read = (
    text: string,
    { quote = text, kind = "company", focus = null as string | null } = {},
  ) => {
    const draft = note(text, { quote, kind: kind as "company" | "contact", company: null });
    const [proposal] = targets(text, [draft], focus, index);
    if (!proposal) throw new Error("expected a proposal");
    return {
      decision: proposal.target.decision,
      entityId: proposal.target.entityId,
      quote: proposal.target.mention?.quote,
      records: proposal.target.candidates.flatMap(({ entityId }) => entityId ?? []).sort(),
      flags: proposal.riskFlags.flatMap(({ kind, field }) => (field === "target" ? [kind] : [])),
    };
  };

  it("links the name inside, and marks it", () => {
    for (const quote of [
      "Tidewater Biotech in Denver",
      "Tidewater Biotech, the Denver one",
      "Tidewater Biotech renewal call went well.",
      "At Tidewater Biotech, nobody signs before March.",
    ]) {
      expect(read(`${quote} They want more.`, { quote }), quote).toMatchObject({
        decision: "linked",
        entityId: "tidewater",
        quote: "Tidewater Biotech",
        flags: ["link_uncertain"],
      });
    }
  });

  it("has nothing to mark when it's the open account", () => {
    const found = read("Tidewater Biotech in Denver wants more", { focus: "tidewater" });
    expect(found).toMatchObject({ decision: "linked", entityId: "tidewater", flags: [] });
    expect(found.quote).toBe("Tidewater Biotech");
  });

  it("reads the kind the model gave: the person, not their company", () => {
    const text = "Omar Haddad at Blue Harbor wants a demo";
    expect(read(text, { kind: "contact" })).toMatchObject({ entityId: "omar" });
    expect(read(text)).toMatchObject({ entityId: "harbor" });
  });

  it("asks when two records are named, whichever account is open", () => {
    for (const focus of [null, "tidewater", "harbor"]) {
      const found = read("Tidewater, not to be mixed up with Tidewatch Group", { focus });
      expect(found.decision, String(focus)).toBe("ask");
      expect(found.records).toEqual(expect.arrayContaining(["tidewatch", "tidewater"]));
    }
  });

  it("asks between names that sound alike", () => {
    const found = read("Lumen Foundry in Denver wants more");
    expect(found.decision).toBe("ask");
    expect(found.records).toEqual(["lumen", "lumin"]);
  });

  it("asks when another account is open", () => {
    const found = read("They're leaving Tidewater Biotech for us", { focus: "harbor" });
    expect(found.decision).toBe("ask");
    expect(found.records).toEqual(["harbor", "tidewater"]);
  });

  it("never takes part of a longer name, or the second person said", () => {
    for (const text of [
      "Tidewater Biotech Marine wants a demo",
      "Tidewater Biotech & Sons wants a demo",
      "North Tidewater wants a demo",
    ]) {
      expect(read(text).entityId, text).toBeNull();
    }
    const stranger = read("Priya, who works with Omar Haddad, wants a demo", { kind: "contact" });
    expect(stranger.entityId).toBeNull();
  });
});

describe("a note on a company's own name", () => {
  const text = "Blue Harbor Analytics wants three more sites";
  const read = (kind: "company" | "contact" | "deal", focus: string | null) =>
    target(text, note(text, { quote: "Blue Harbor Analytics", kind, company: null }), focus);

  it("is about the company, whatever kind the model gave", () => {
    for (const kind of ["company", "contact", "deal"] as const) {
      for (const focus of [null, "harbor"]) {
        const found = read(kind, focus);
        expect(found, `${kind} ${focus}`).toMatchObject({
          decision: "linked",
          entityId: "harbor",
          kind: "company",
          flags: [],
        });
      }
    }
  });

  it("leaves other cards' deals alone: a task may be about the deal", () => {
    const task: ToolProposal = {
      type: "task",
      target: { quote: "Blue Harbor Analytics", kind: "deal", company: null },
      fields: { title: { value: text, quote: text }, dueDate: null },
    };
    expect(target(text, task)).toMatchObject({ entityId: "harbor-deal", kind: "deal" });
  });
});

describe("namesSaid", () => {
  const names = (text: string) =>
    namesSaid([said(text)], INDEX).map(({ location, kinds }) => [
      text.slice(location.span[0], location.span[1]),
      ...kinds,
    ]);

  it("reads the longest name at each place, through punctuation and possessives", () => {
    expect(names("Blue Harbor Analytics' rollout; Priya Nair's team, Tidewater.")).toEqual([
      ["Blue Harbor Analytics", "company"],
      ["Priya Nair", "contact"],
      ["Tidewater", "company"],
    ]);
  });

  it("takes a one-word name only when it's capitalized", () => {
    expect(names("a beacon for Beacon")).toEqual([["Beacon", "company"]]);
  });
});
