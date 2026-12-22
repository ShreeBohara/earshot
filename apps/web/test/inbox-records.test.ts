// The records a card without one can be given: the kinds each type takes, the few offered first,
// the search, and that each record picked by its id is the one linked.
import { TARGET_KINDS } from "@earshot/agent/link-context";
import { companies, contacts, deals } from "@earshot/demo-crm";
import { correctProposal } from "@earshot/understanding/correct";
import { buildLinkIndex } from "@earshot/understanding/link";
import { describe, expect, it, vi } from "vitest";
import {
  fetchRecords,
  localRecordSource,
  RECORD_KINDS,
  RECORD_SEARCH_LIMIT,
  searchRecords,
  suggestedRecords,
} from "@/lib/inbox/records";
import type { InboxEntity, InboxProposal } from "@/lib/inbox/types";

const entity = (
  id: string,
  kind: InboxEntity["kind"],
  name: string,
  accountId: string | null = kind === "company" ? id : null,
): InboxEntity => ({ id, kind, name, accountId, values: {} });

const ROWS = [
  entity("co_ridge", "company", "Ridge Foods"),
  entity("co_mer", "company", "Meridian Robotics"),
  entity("ct_alan", "contact", "Alan Foster", "co_ridge"),
  entity("ct_allen", "contact", "Allen Foster", "co_mer"),
  entity("dl_ridge", "deal", "Ridge Foods - Renewal", "co_ridge"),
  entity("dl_mer", "deal", "Meridian Robotics - Pilot", "co_mer"),
];
const ENTITIES = Object.fromEntries(ROWS.map((row) => [row.id, row]));

function proposal(id: string, overrides: Partial<InboxProposal> = {}): InboxProposal {
  return {
    proposalId: id,
    type: "note",
    targetEntityId: null,
    target: {
      decision: "none",
      entityId: null,
      kind: null,
      basis: null,
      p: null,
      mention: null,
      company: null,
      candidates: [],
    },
    status: "proposed",
    fields: {},
    riskFlags: [],
    conflicts: [],
    supersedes: null,
    supersededBy: null,
    snoozedUntil: null,
    followups: [],
    seq: 1,
    ts: "2026-11-20T15:00:00.000Z",
    review: null,
    sync: null,
    ...overrides,
  };
}

const linkedTo = (id: string, entityId: string) =>
  proposal(id, {
    target: { ...proposal(id).target, decision: "linked", entityId, basis: "exact", p: 1 },
  });

/** The demo CRM as a session holds it, each contact and deal with its company. */
const DEMO_CRM_RECORDS = [
  ...companies.map(({ id, name, aliases }) => ({ id, kind: "company" as const, name, aliases })),
  ...contacts.map(({ id, firstName, lastName, companyId }) => ({
    id,
    kind: "contact" as const,
    name: `${firstName} ${lastName}`,
    aliases: [],
    parentId: companyId,
  })),
  ...deals.map(({ id, name, companyId }) => ({
    id,
    kind: "deal" as const,
    name,
    aliases: [],
    parentId: companyId,
  })),
];

const ids = (options: readonly { id: string }[]) => options.map((option) => option.id);

describe("the record search", () => {
  it("takes the kinds the linker takes for each proposal type", () => {
    expect(RECORD_KINDS).toEqual(TARGET_KINDS);
  });

  it("matches every word, in the name or the account's, whatever the case and accents", () => {
    expect(ids(searchRecords(ROWS, "note", "foster", null))).toEqual(["ct_alan", "ct_allen"]);
    expect(searchRecords(ROWS, "note", "  FÓSTER meridian ", null)).toEqual([
      { id: "ct_allen", name: "Allen Foster", detail: "Contact · Meridian Robotics" },
    ]);
    expect(searchRecords(ROWS, "note", "nobody", null)).toEqual([]);
    expect(searchRecords(ROWS, "note", "—", null)).toEqual([]);
  });

  it("finds only records the card's type takes", () => {
    expect(ids(searchRecords(ROWS, "deal_update", "", null))).toEqual(["dl_ridge", "dl_mer"]);
    expect(ids(searchRecords(ROWS, "contact", "meridian", null))).toEqual(["ct_allen"]);
  });

  it("puts names that start with the words first, and the debrief's account before others", () => {
    expect(ids(searchRecords(ROWS, "note", "meridian", null))).toEqual([
      "co_mer",
      "dl_mer",
      "ct_allen",
    ]);
    expect(ids(searchRecords(ROWS, "note", "foster", "co_mer"))).toEqual(["ct_allen", "ct_alan"]);
    expect(ids(searchRecords(ROWS, "note", "", "co_mer")).slice(0, 3)).toEqual([
      "co_mer",
      "ct_allen",
      "dl_mer",
    ]);
  });

  it("answers at most its limit, each record once", () => {
    const many = Array.from({ length: 60 }, (_, n) => entity(`co_${n}`, "company", `Acme ${n}`));
    expect(searchRecords([...many, ...many], "note", "acme", null)).toHaveLength(
      RECORD_SEARCH_LIMIT,
    );
  });

  it("searches the tray's own records, and the inbox's through its route", async () => {
    const { signal } = new AbortController();
    const request = { sessionId: "s 1", type: "contact", query: "a&b" } as const;
    await expect(
      localRecordSource(ENTITIES, null)({ ...request, query: "allen" }, signal),
    ).resolves.toHaveLength(1);
    const records = [{ id: "ct_1", name: "Allen Foster", detail: "Contact" }];
    const fetched = vi.spyOn(globalThis, "fetch");
    fetched.mockResolvedValueOnce(Response.json({ records }));
    await expect(fetchRecords(request, signal)).resolves.toEqual(records);
    expect(fetched.mock.calls[0]?.[0]).toBe("/api/inbox/records?session=s+1&type=contact&q=a%26b");
    fetched.mockResolvedValueOnce(Response.json({ error: "server_error" }, { status: 500 }));
    await expect(fetchRecords(request, signal)).resolves.toBeNull();
    fetched.mockRestore();
  });
});

describe("the records offered first", () => {
  it("offers what the debrief's other cards are about, then its account's", () => {
    const card = proposal("p1");
    const session = { focusEntityId: "co_mer", proposals: [card, linkedTo("p2", "ct_alan")] };
    expect(ids(suggestedRecords(card, session, ENTITIES))).toEqual([
      "ct_alan",
      "co_mer",
      "co_ridge",
      "ct_allen",
    ]);
  });

  it("keeps to the type's kinds, skips replaced and rejected cards, and may offer nothing", () => {
    const card = proposal("p1", { type: "deal_update" });
    const session = {
      focusEntityId: null,
      proposals: [
        card,
        linkedTo("p2", "dl_mer"),
        { ...linkedTo("p3", "dl_ridge"), status: "rejected" as const },
        { ...linkedTo("p4", "dl_ridge"), status: "superseded" as const },
      ],
    };
    expect(ids(suggestedRecords(card, session, ENTITIES))).toEqual(["dl_mer"]);
    expect(suggestedRecords(card, { focusEntityId: null, proposals: [card] }, ENTITIES)).toEqual(
      [],
    );
  });
});

describe("a record picked by its id", () => {
  it("is the one linked, for every record in the demo CRM and every type that takes it", () => {
    const wrong: string[] = [];
    for (const record of DEMO_CRM_RECORDS) {
      for (const type of ["note", "contact", "deal_update"] as const) {
        const kinds = TARGET_KINDS[type];
        if (!kinds.includes(record.kind)) continue;
        const result = correctProposal(
          { ...proposal("p1", { type }), linker: null },
          "target",
          [
            {
              utteranceId: "01a1c6e2-0000-7000-8000-00000000000a",
              text: record.name,
              input: "typed",
            } as never,
          ],
          {
            index: buildLinkIndex([record]),
            focusEntityId: null,
            recent: [],
            kinds,
            callTime: "2026-11-20T15:00:00.000Z",
            timeZone: "UTC",
          },
        );
        if (!result.ok || result.value !== record.id) wrong.push(`${type}: ${record.name}`);
      }
    }
    expect(DEMO_CRM_RECORDS.length).toBeGreaterThan(200);
    expect(wrong).toEqual([]);
  });
});
