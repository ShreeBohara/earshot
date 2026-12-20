// The account pages' rules (Phase 7 WP3), pure: which turns belong to an account (ADR-0058),
// where a CRM value came from, how the timeline pages, how the list searches, and the words.
import { describe, expect, it } from "vitest";
import {
  changeWords,
  isClosedStage,
  provenanceWords,
  reviewState,
  shownCount,
  truncatedCount,
  UNLISTED_STAGE,
  valueWords,
} from "@/lib/accounts/copy";
import {
  type MemberProposal,
  memberTurns,
  proposalTarget,
  proposalTurns,
  sessionInAccount,
} from "@/lib/accounts/membership";
import {
  type Approval,
  type ChangeRow,
  currentProvenance,
  fieldHistory,
  sameValue,
} from "@/lib/accounts/provenance";
import { foldText, SEARCH_QUERY_MAX, searchAccounts, searchQuery } from "@/lib/accounts/search";
import { isOpaqueId, knownStages, resolveStage, stageBook } from "@/lib/accounts/stages";
import { type DebriefKey, interleave, newestFirst, planPage } from "@/lib/accounts/timeline";
import type { AccountRow, TimelineChange, TimelineDebrief } from "@/lib/accounts/types";
import { olderCursor } from "@/lib/inbox/pages";

const id = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const COMPANY = id(1);
const CONTACT = id(2);
const DEAL = id(3);
const ELSEWHERE = id(9);
/** The account's records, in lower case, as the loader passes them. */
const RECORDS = new Set([COMPANY, CONTACT, DEAL]);
const turn = (n: number) => ({ id: id(100 + n) });
const TURNS = [1, 2, 3, 4, 5, 6, 7].map(turn);

/** A proposal made by turn `by`, linked to `entityId`, with the status and review given. */
function proposal(
  by: number,
  entityId: string | null,
  extra: Partial<Pick<MemberProposal, "status" | "review">> & {
    company?: string | null;
  } = {},
): MemberProposal {
  const evidence = { utteranceId: id(100 + by) };
  return {
    status: extra.status ?? "proposed",
    target: {
      entityId,
      mention: { evidence },
      company: extra.company === undefined ? null : { entityId: extra.company, evidence },
    },
    review: extra.review ?? null,
    fields: { title: { evidence } },
  };
}

describe("which turns belong to an account (ADR-0058)", () => {
  it("takes every turn of a debrief recorded on the company or one of its records", () => {
    for (const focus of [COMPANY, CONTACT, DEAL.toUpperCase()]) {
      expect(memberTurns({ focusEntityId: focus }, TURNS, [], RECORDS)).toEqual(
        TURNS.map((t) => t.id),
      );
      expect(sessionInAccount({ focusEntityId: focus }, [], RECORDS)).toBe(true);
    }
  });

  it("takes from a debrief recorded elsewhere only the turns that made a proposal targeting it", () => {
    const proposals = [
      proposal(2, CONTACT), // a contact of the account: turn 2 belongs
      proposal(3, ELSEWHERE), // another account's record: turn 3 doesn't
      // A new contact the linker put at the company: turn 4 belongs.
      proposal(4, null, { company: COMPANY }),
      // Rejected and replaced proposals target nothing: turns 1 and 5 don't belong.
      proposal(1, COMPANY, { status: "rejected" }),
      proposal(5, DEAL, { status: "superseded" }),
      // The reviewer's choice wins over the linker's, both ways: turn 6 belongs, turn 7 doesn't.
      proposal(6, ELSEWHERE, { status: "approved", review: { target: { entityId: DEAL } } }),
      proposal(7, DEAL, { status: "edited", review: { target: { entityId: ELSEWHERE } } }),
    ];
    for (const focusEntityId of [ELSEWHERE, null]) {
      expect(memberTurns({ focusEntityId }, TURNS, proposals, RECORDS)).toEqual([
        id(102),
        id(104),
        id(106),
      ]);
      expect(sessionInAccount({ focusEntityId }, proposals, RECORDS)).toBe(true);
    }
    // A debrief with none of those has no turn in the account, and isn't in it.
    const others = [proposals[1], proposals[3], proposals[4], proposals[6]].filter(
      (p): p is MemberProposal => p !== undefined,
    );
    expect(memberTurns({ focusEntityId: ELSEWHERE }, TURNS, others, RECORDS)).toEqual([]);
    expect(sessionInAccount({ focusEntityId: ELSEWHERE }, others, RECORDS)).toBe(false);
  });

  it("counts a proposal made by every turn its evidence quotes, and a reopened review as none", () => {
    const made: MemberProposal = {
      ...proposal(2, CONTACT),
      fields: { name: { evidence: { utteranceId: id(103).toUpperCase() } } },
    };
    expect(proposalTurns(made)).toEqual([id(103), id(102)]);
    // A review choosing a new record falls back to the company the linker named.
    expect(
      proposalTarget(
        proposal(1, CONTACT, { company: COMPANY, review: { target: { entityId: null } } }),
      ),
    ).toBe(COMPANY);
    // A reopened card's review chose nothing: the linker's record stands.
    expect(proposalTarget(proposal(1, CONTACT, { review: { target: null } }))).toBe(CONTACT);
  });
});

const T = (day: number, hour = 12) => new Date(Date.UTC(2026, 11, day, hour)).toISOString();

function change(
  n: number,
  at: string,
  old: ChangeRow["old"],
  next: ChangeRow["new"],
  source = "sync",
  field = "amount",
): ChangeRow {
  return { id: id(500 + n), entityId: DEAL, field, old, new: next, changedAt: at, source };
}

function approval(n: number, reviewedAt: string, value: Approval["value"], field = "amount") {
  return {
    proposalId: id(700 + n),
    sessionId: id(800 + n),
    debriefAt: T(1),
    entityId: DEAL,
    field,
    value,
    reviewedAt,
  } satisfies Approval;
}

describe("where a CRM value came from", () => {
  it("compares values as the CRM keeps them", () => {
    expect(sameValue("stage", "contract sent", "contractsent")).toBe(true);
    expect(sameValue("stage", "Contract Sent", "contractsent")).toBe(true);
    expect(sameValue("stage", "closed won", "closedlost")).toBe(false);
    expect(sameValue("amount", 9500, "9500")).toBe(true);
    expect(sameValue("amount", 9500, 9501)).toBe(false);
    expect(sameValue("closeDate", "2027-02-21", "2027-02-21T00:00:00.000Z")).toBe(true);
    expect(sameValue("title", " Finance Director", "finance director")).toBe(true);
    expect(sameValue("title", null, null)).toBe(true);
    expect(sameValue("title", null, "finance director")).toBe(false);
  });

  it("reads a synced change after an approval of that value as the debrief's, newest first", () => {
    const history = fieldHistory(
      [
        change(2, T(10), 6600, 9500), // the approval's sync
        change(1, T(5), 6000, 6600, "demo"), // "Simulate a CRM change"
        change(3, T(12), 9500, 12000), // synced, but no approval says 12000: the CRM's
      ],
      [approval(1, T(9), 9500)],
    );
    expect(history.map((entry) => [entry.id, entry.provenance.kind])).toEqual([
      [id(503), "crm"],
      [id(502), "debrief"],
      [id(501), "crm"],
    ]);
    expect(history[1]?.provenance).toEqual({
      kind: "debrief",
      sessionId: id(801),
      debriefAt: T(1),
      proposalId: id(701),
    });
    expect(currentProvenance("amount", 12000, history)).toEqual({
      kind: "crm",
      changedAt: T(12),
    });
    // A value the history doesn't end with (or no history) is the CRM's own.
    expect(currentProvenance("amount", 13000, history)).toEqual({ kind: "mirror" });
    expect(currentProvenance("amount", 13000, [])).toEqual({ kind: "mirror" });
  });

  it("needs the approval between the field's previous change and this one, and the latest wins", () => {
    const changes = [change(1, T(5), 6000, 6600, "demo"), change(2, T(10), 6600, 9500)];
    // Approved before the CRM's own change: that change came between, so it's not the source.
    expect(fieldHistory(changes, [approval(1, T(4), 9500)])[0]?.provenance.kind).toBe("crm");
    // Approved after the sync: it can't have caused it.
    expect(fieldHistory(changes, [approval(1, T(11), 9500)])[0]?.provenance.kind).toBe("crm");
    // Two approvals of the value in the window: the latest.
    const [latest] = fieldHistory(changes, [approval(1, T(6), 9500), approval(2, T(8), 9500)]);
    expect(latest?.provenance).toMatchObject({ kind: "debrief", proposalId: id(702) });
    // A stage approved in words lands as the CRM's id.
    const [stage] = fieldHistory(
      [change(3, T(10), "appointmentscheduled", "contractsent", "sync", "stage")],
      [approval(3, T(9), "contract sent", "stage")],
    );
    expect(stage?.provenance.kind).toBe("debrief");
  });

  it("reads a new record's arrival as the debrief's that approved it", () => {
    const arrival = {
      ...change(1, T(10), null, "Rhianon Price", "sync", "name"),
      entityId: CONTACT,
    };
    const approved = { ...approval(1, T(9), "Rhianon Price", "name"), entityId: null };
    expect(fieldHistory([arrival], [approved])[0]?.provenance.kind).toBe("debrief");
    // A rename isn't an arrival.
    const rename = { ...arrival, old: "R. Price" };
    expect(fieldHistory([rename], [approved])[0]?.provenance.kind).toBe("crm");
  });
});

describe("the timeline's pages", () => {
  const debriefs: DebriefKey[] = [1, 2, 3, 4, 5, 6, 7]
    .map((day) => ({ sessionId: id(200 + day), startedAt: T(day * 2) }))
    .sort(newestFirst);

  function view(key: DebriefKey): TimelineDebrief {
    return { ...key, focused: true, focus: null, headline: null, turns: [] };
  }

  function crmChange(n: number, at: string): TimelineChange {
    return {
      id: id(600 + n),
      entityId: DEAL,
      entityName: "Acme - Expansion",
      entityKind: "deal",
      field: "stage",
      old: "appointmentscheduled",
      new: "qualifiedtobuy",
      changedAt: at,
      currency: null,
      provenance: { kind: "crm", changedAt: at },
    };
  }

  it("pages five debriefs at a time, newest first, and each change lands on exactly one page", () => {
    const first = planPage(debriefs, null);
    expect(first.sessions.map((key) => key.sessionId)).toEqual(
      [7, 6, 5, 4, 3].map((day) => id(200 + day)),
    );
    expect(first.older).toBe(olderCursor(debriefs[4] as DebriefKey));
    const second = planPage(debriefs, first.older);
    expect(second.sessions.map((key) => key.sessionId)).toEqual([id(202), id(201)]);
    expect(second.older).toBeNull();
    // A cursor that doesn't parse is the first page.
    expect(planPage(debriefs, "nonsense").sessions).toEqual(first.sessions);

    const changes = [
      crmChange(1, T(20)), // after every debrief: the first page's top
      crmChange(2, T(9)), // between the 4th and 5th debriefs (days 8 and 10)
      crmChange(3, T(6)), // at the 3rd debrief's very start: first page, above it
      crmChange(4, T(5)), // between the 2nd and 3rd: the second page
      crmChange(5, T(1)), // older than every debrief: the last page
    ];
    const pages = [first, second].map((plan) =>
      interleave(
        debriefs.filter((key) => plan.sessions.includes(key)).map(view),
        changes,
        plan,
      ).map((item) => (item.kind === "change" ? item.change.id : item.debrief.sessionId)),
    );
    expect(pages[0]).toEqual([
      id(601),
      id(207),
      id(206),
      id(205),
      id(602),
      id(204),
      id(603),
      id(203),
    ]);
    expect(pages[1]).toEqual([id(604), id(202), id(201), id(605)]);
  });
});

describe("the list's search", () => {
  const row = (name: string, domain: string | null): AccountRow => ({
    id: name,
    name,
    domain,
    deal: null,
    lastDebriefAt: null,
    debriefs: 0,
    lastActivityAt: null,
  });
  const rows = [
    row("Acme Dynamics", "acmedynamics.example"),
    row("Akme Dynamics", "akme.example"),
    row("Café Ñandú", null),
  ];

  it("folds case, accents, and punctuation, and needs every word", () => {
    expect(foldText("  Café  Ñandú, Inc. ")).toBe("cafe nandu inc");
    const names = (query: string) => searchAccounts(rows, query).map((r) => r.name);
    expect(names("acme")).toEqual(["Acme Dynamics"]);
    expect(names("DYNAMICS")).toEqual(["Acme Dynamics", "Akme Dynamics"]);
    expect(names("dyn akme")).toEqual(["Akme Dynamics"]);
    expect(names("akme.example")).toEqual(["Akme Dynamics"]);
    expect(names("cafe nandu")).toEqual(["Café Ñandú"]);
    expect(names("   ")).toHaveLength(3);
    expect(names("nothing")).toEqual([]);
  });

  it("stays linear on long input", () => {
    const started = performance.now();
    foldText(`${"a-".repeat(50_000)}!`);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("takes a query past the list trimmed, without control characters, at most 100 characters", () => {
    expect(SEARCH_QUERY_MAX).toBe(100);
    expect(searchQuery("  Acme  ")).toBe("Acme");
    expect(searchQuery("   ")).toBe("");
    expect(searchQuery("Ac\u0000me\u007f\n")).toBe("Acme");
    expect(searchQuery("100% snake_case \\")).toBe("100% snake_case \\");
    expect(searchQuery("x".repeat(500))).toBe("x".repeat(100));
    // Characters, not UTF-16 units: an emoji counts once, and is never cut in half.
    expect(Array.from(searchQuery("🎉".repeat(150)))).toHaveLength(100);
    expect(searchQuery(`${"y".repeat(99)} z`)).toBe("y".repeat(99));
  });
});

describe("deal stages", () => {
  it("reads a stage as closed by its label and its id together", () => {
    const closed = (label: string) => isClosedStage({ id: id(7), label });
    // Attio's defaults, HubSpot's, and either spelling.
    expect(closed("Won 🎉")).toBe(true);
    expect(closed("Lost")).toBe(true);
    expect(closed("Closed won")).toBe(true);
    expect(closed("🎉 won")).toBe(true);
    expect(isClosedStage({ id: "closedlost" })).toBe(true);
    expect(isClosedStage({ id: "CLOSED_WON", label: "Deal won" })).toBe(true);
    // Words that only start alike, and the known limits: other words for a closed stage.
    expect(closed("Closing")).toBe(false);
    expect(closed("Wonderful")).toBe(false);
    expect(closed("Lostwax casting")).toBe(false);
    expect(closed("Signed")).toBe(false);
    expect(isClosedStage({ id: "CUSTOMER", label: "Customer" })).toBe(false);
    expect(isClosedStage({ id: null })).toBe(false);
    // Where the CRM says (HubSpot's `metadata.isClosed`), its word wins.
    expect(isClosedStage({ id: "1003", label: "Signed", closed: true })).toBe(true);
    expect(isClosedStage({ id: "closedwon", label: "Closed won", closed: false })).toBe(false);
  });

  it("stays linear on long labels", () => {
    const started = performance.now();
    isClosedStage({ id: "x".repeat(100_000), label: `${"🎉".repeat(50_000)}wonder` });
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("resolves a stage to its CRM's label, its deal's pipeline first, and never shows an opaque id", () => {
    const book = stageBook([
      {
        id: "attio",
        stages: [
          { stageId: id(1), pipelineId: null, label: "In progress" },
          { stageId: id(2), pipelineId: null, label: "Won 🎉" },
        ],
      },
      {
        id: "hubspot",
        stages: [
          { stageId: "1001", pipelineId: "p1", label: "Discovery" },
          { stageId: "1001", pipelineId: "p2", label: "Qualified" },
          { stageId: "1002", pipelineId: "p2", label: "Signed", closed: true },
        ],
      },
      { id: "twenty", stages: [{ stageId: "PROPOSAL", pipelineId: null, label: "Proposal" }] },
      { id: "disconnected", stages: null },
    ]);
    expect(resolveStage(book, "attio", id(1))).toEqual({ value: "In progress", closed: false });
    expect(resolveStage(book, "attio", ` ${id(2)} `)).toEqual({ value: "Won 🎉", closed: true });
    // An id in two pipelines: the deal's own, when the mirror holds it; else the first listed.
    expect(resolveStage(book, "hubspot", "1001", "p2")?.value).toBe("Qualified");
    expect(resolveStage(book, "hubspot", "1001")?.value).toBe("Discovery");
    expect(resolveStage(book, "hubspot", 1001, "p9")?.value).toBe("Discovery");
    expect(resolveStage(book, "hubspot", "1002")).toEqual({ value: "Signed", closed: true });
    // Twenty's option by its value, or by its label.
    expect(resolveStage(book, "twenty", "PROPOSAL")?.value).toBe("Proposal");
    expect(resolveStage(book, "twenty", "Proposal")?.value).toBe("Proposal");
    // An id no schema lists: words for an opaque one, its words for a readable one.
    const unlisted = { value: UNLISTED_STAGE, closed: false };
    expect(resolveStage(book, "attio", id(3))).toEqual(unlisted);
    expect(resolveStage(book, "hubspot", 4242)).toEqual(unlisted);
    expect(resolveStage(book, "disconnected", "1001")).toEqual(unlisted);
    expect(resolveStage(book, "elsewhere", "closedwon")).toEqual({
      value: "closedwon",
      closed: true,
    });
    // The demo CRM keeps its own ids, which the pages put in words.
    expect(resolveStage(book, null, "contractsent")).toEqual({
      value: "contractsent",
      closed: false,
    });
    expect(resolveStage(book, null, "closedlost")?.closed).toBe(true);
    for (const none of [null, "", "  ", true, {}])
      expect(resolveStage(book, "attio", none)).toBe(null);
  });

  it("reads only well-formed stages from a cached schema, and knows an opaque id", () => {
    expect(knownStages(undefined)).toEqual([]);
    expect(
      knownStages([
        null,
        "1001",
        { stageId: "1001" },
        { stageId: "1002", label: " Signed ", pipelineId: "", closed: "true" },
      ]),
    ).toEqual([{ stageId: "1002", pipelineId: null, label: "Signed" }]);
    expect(isOpaqueId(id(1).toUpperCase())).toBe(true);
    expect(isOpaqueId("1234567")).toBe(true);
    expect(isOpaqueId("12-34")).toBe(true);
    expect(isOpaqueId("PROPOSAL")).toBe(false);
    expect(isOpaqueId("closedwon")).toBe(false);
    expect(valueWords("stage", UNLISTED_STAGE)).toBe(UNLISTED_STAGE);
    expect(valueWords("stage", "Won 🎉")).toBe("Won 🎉");
  });
});

describe("the account pages' words", () => {
  it("says values, provenance, reviews, and changes as the page shows them", () => {
    expect(valueWords("stage", "contractsent")).toBe("Contract sent");
    expect(valueWords("stage", "contract sent")).toBe("Contract sent");
    expect(valueWords("amount", 9500, "USD")).toBe("$9,500");
    expect(valueWords("closeDate", "2027-01-04")).toBe("Jan 4, 2027");
    expect(valueWords("closeDate", null)).toBe("None");
    expect(provenanceWords({ kind: "mirror" })).toBe("from the CRM");
    expect(provenanceWords({ kind: "crm", changedAt: T(1) })).toBe("changed in the CRM on");
    expect(
      provenanceWords({ kind: "debrief", sessionId: "", debriefAt: T(1), proposalId: "" }),
    ).toBe("from your debrief on");
    expect(reviewState("approved")).toMatchObject({ state: "synced", decided: "approved" });
    expect(reviewState("proposed")).toMatchObject({ state: "proposed", label: "Pending review" });
    expect(reviewState("rejected")).toMatchObject({ state: "neutral", decided: "rejected" });
    const stage = { entityName: "Acme - Expansion", field: "stage", currency: null };
    expect(changeWords({ ...stage, old: "appointmentscheduled", new: "contractsent" })).toBe(
      "Stage: Appointment scheduled → Contract sent",
    );
    expect(changeWords({ ...stage, field: "name", old: null, new: "Acme - Expansion" })).toBe(
      "Acme - Expansion added to the CRM",
    );
    expect(shownCount(3, 60)).toBe("Showing 3 of 60 accounts");
    expect(shownCount(1, 1)).toBe("1 account");
    // A workspace with more companies than the list: where the search past it stands.
    expect(truncatedCount(500, 1_240, "idle")).toBe(
      "Showing 500 of 1,240 accounts; search finds the rest.",
    );
    expect(truncatedCount(3, 1_240, "searching")).toBe(
      "Showing 3 of 1,240 accounts; searching the rest…",
    );
    expect(truncatedCount(7, 1_240, "found")).toBe("Showing 7 of 1,240 accounts");
    expect(truncatedCount(55, 1_240, "more")).toBe(
      "Showing 55 of 1,240 accounts. More match: narrow your search to see them.",
    );
    expect(truncatedCount(3, 1_240, "failed")).toBe(
      "Showing 3 of 1,240 accounts. Couldn’t search the rest; try again.",
    );
  });
});
