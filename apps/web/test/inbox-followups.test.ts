// Which follow-up questions still show (ADR-0064): SessionDO asks about each turn's cards alone, and
// a question another of the debrief's cards answers is hidden, whichever was said first.
import { followupsFor } from "@earshot/understanding/followups";
import { describe, expect, it } from "vitest";
import { openFollowups } from "@/lib/inbox/followups";
import { decisionReview, reviewedState } from "@/lib/inbox/review";
import type { InboxProposal } from "@/lib/inbox/types";

const DEAL = "deal_rollout";
type Options = Parameters<typeof openFollowups>[1];
const NONE: Options = { closed: new Set(), answering: null };

let next = 0;
/** A card on the deal, with the questions SessionDO asks when its turn made only this card. */
function card(
  fields: Readonly<Record<string, string | number>>,
  overrides: Partial<InboxProposal> = {},
): InboxProposal {
  next += 1;
  const id = next.toString().padStart(4, "0");
  const evidence = {
    utteranceId: `01a1c6e2-0000-7000-8000-00000000${id}`,
    span: [0, 4] as [number, number],
    audioMs: [0, 100] as [number, number],
    confidence: 0.9,
  };
  const made: InboxProposal = {
    proposalId: `01a1c6e2-0000-7000-8000-00000001${id}`,
    type: "deal_update",
    targetEntityId: DEAL,
    target: {
      decision: "linked",
      entityId: DEAL,
      kind: "deal",
      basis: "exact",
      p: 0.99,
      mention: null,
      company: null,
      candidates: [{ entityId: DEAL, p: 0.99 }],
    },
    status: "proposed",
    fields: Object.fromEntries(
      Object.entries(fields).map(([name, value]) => [name, { value, evidence }]),
    ),
    riskFlags: [],
    conflicts: [],
    supersedes: null,
    supersededBy: null,
    snoozedUntil: null,
    followups: [],
    seq: next,
    ts: "2026-12-22T15:00:00.000Z",
    review: null,
    sync: null,
    ...overrides,
  };
  const followups = followupsFor([{ ...made, status: "proposed" }]).map((question) => ({
    questionId: `01a1c6e2-0000-7000-8000-00000002${id}`,
    askedAbout: made.proposalId,
    field: question.field,
    rule: question.rule,
    text: question.text,
    status: "open" as const,
    answeredBy: null,
  }));
  return { ...made, followups: followups as unknown as InboxProposal["followups"] };
}

const asked = (proposals: InboxProposal[], options: Options = NONE) =>
  [...openFollowups(proposals, options).values()].flat().map((question) => question.text);

const review = (decision: "approved" | "rejected", entityId?: string | null) =>
  ({
    reviewId: "01a1c6e2-0000-7000-8000-00000000ff01",
    decision,
    target: entityId === undefined ? null : { entityId },
    mode: "single",
    batchId: null,
    undoes: null,
    syncEligibleAt: null,
    ts: "2026-12-22T15:01:00.000Z",
  }) as InboxProposal["review"];

describe("a deal's amount, asked for and given on another card", () => {
  it("is asked while no card carries it", () => {
    expect(asked([card({ stage: "closed won" })])).toEqual(["What's the amount?"]);
  });

  it("isn't asked once a later card brings it, nor when an earlier one had", () => {
    const stage = card({ stage: "closed won" });
    const amount = card({ amount: 81_500 });
    expect(asked([stage, amount])).toEqual([]);
    expect(asked([amount, stage])).toEqual([]);
  });

  it.each(["approved", "edited", "synced", "failed"] as const)(
    "counts a card that's %s",
    (status) => {
      expect(asked([card({ stage: "closed won" }), card({ amount: 81_500 }, { status })])).toEqual(
        [],
      );
    },
  );

  it("is asked again when the card that answered it is rejected, until that's undone", () => {
    const stage = card({ stage: "closed won" });
    const amount = card({ amount: 81_500 });
    const rejected: InboxProposal = { ...amount, status: "rejected", review: review("rejected") };
    expect(asked([stage, rejected])).toEqual(["What's the amount?"]);
    expect(asked([stage, amount])).toEqual([]);
  });

  it("reads a corrected amount card's replacement, not the card it replaced", () => {
    const stage = card({ stage: "closed won" });
    const old = card({ amount: 81_500 }, { status: "superseded" });
    expect(asked([stage, old])).toEqual(["What's the amount?"]);
    expect(asked([stage, old, card({ amount: 18_500 })])).toEqual([]);
  });

  it("isn't answered by another deal's amount, nor by a card whose record is still a question", () => {
    const stage = card({ stage: "closed won" });
    const base = card({ amount: 81_500 });
    const other = { ...base.target, entityId: "deal_other" };
    expect(asked([stage, { ...base, target: other }])).toEqual(["What's the amount?"]);
    const ask = { ...base.target, decision: "ask" as const, entityId: null };
    expect(asked([stage, { ...base, target: ask }])).toEqual(["What's the amount?"]);
    // Accepted with this deal chosen, it answers; with a new record chosen, it doesn't.
    const chosen = { ...base, target: ask, status: "approved" as const };
    expect(asked([stage, { ...chosen, review: review("approved", DEAL) }])).toEqual([]);
    expect(asked([stage, { ...chosen, review: review("approved", null) }])).toEqual([
      "What's the amount?",
    ]);
  });

  it("reads the amount as the reviewer edited it: one cleared is missing again", () => {
    const stage = card({ stage: "closed won" });
    const amount = card({ amount: 81_500, closeDate: "2027-01-15" });
    const edited = (after: number | null) => {
      const sent = decisionReview({
        proposal: amount,
        entities: {},
        decision: "edited",
        editDiff: { amount: { before: 81_500, after } },
        timing: { decisionMs: 900, handlingMs: 900 },
        input: "keyboard",
        surface: "inbox",
      });
      return { ...amount, ...reviewedState(sent, new Date(), 30_000) };
    };
    expect(asked([stage, edited(80_000)])).toEqual([]);
    expect(asked([stage, edited(null)])).toEqual(["What's the amount?"]);
  });

  it("isn't answered by a card without an amount", () => {
    expect(asked([card({ stage: "closed won" }), card({ closeDate: "2027-01-15" })])).toEqual([
      "What's the amount?",
    ]);
  });
});

describe("the other questions", () => {
  it("keeps asking for a task's date, whatever another task for the same record says", () => {
    const undated = card({ title: "Send the plan" }, { type: "task" });
    const dated = card({ title: "Call them", dueDate: "2026-12-24" }, { type: "task" });
    expect(asked([undated, dated])).toEqual(["When is it due?"]);
  });

  it("leaves out the ones this page skipped", () => {
    const stage = card({ stage: "closed won" });
    const closed = new Set(stage.followups.map((question) => question.questionId));
    expect(asked([stage], { closed, answering: null })).toEqual([]);
  });

  it("keeps the one being answered, so typed words aren't lost", () => {
    const stage = card({ stage: "closed won" });
    const answering = stage.followups[0]?.questionId ?? "";
    const amount = card({ amount: 81_500 });
    expect(asked([stage, amount], { closed: new Set(), answering })).toEqual([
      "What's the amount?",
    ]);
  });
});
