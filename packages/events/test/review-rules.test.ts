import { ProposalReviewedV3, ProposalSnoozedV1 } from "@earshot/core";
import { describe, expect, it } from "vitest";
import {
  checkReview,
  checkReviews,
  checkSnooze,
  type ProposalView,
  proposalsProjection,
  type ReviewRefusal,
  type ReviewRuleContext,
  replay,
} from "../src";
import {
  anyFlagTier,
  type EventBody,
  proposalV2,
  REVIEWER,
  reopen,
  reviewV2,
  sealed,
  sessionLog,
  snoozed,
  started,
  syncConflicted,
  synced,
  syncFailed,
  syncReopen,
  syncStarted,
  utterance,
  uuid,
} from "./helpers";

const unflagged = { riskFlags: [] };

/**
 * The session's proposals, as the writers see them:
 * 1. linked to uuid(6001), with uuid(6002) among its candidates, unmarked;
 * 2. an ask between uuid(6001), uuid(6002), and a new record, marked;
 * 3. a new record, with uuid(6003) a candidate, marked;
 * 4. no record, unmarked;
 * 5. approved (review uuid(7005));
 * 6. superseded by 7, which is linked and unmarked;
 * 8. approved, then reopened (review uuid(7108), the latest);
 * 9. rejected (review uuid(7009));
 * 10. a new record, unmarked.
 */
const proposals: readonly ProposalView[] = replay(
  sessionLog([
    started(),
    utterance(1),
    proposalV2(1, {}, unflagged),
    proposalV2(
      2,
      {
        decision: "ask",
        entityId: null,
        basis: null,
        p: 0.48,
        candidates: [
          { entityId: uuid(6001), p: 0.48 },
          { entityId: uuid(6002), p: 0.4 },
          { entityId: null, p: 0.12 },
        ],
      },
      { riskFlags: [{ kind: "ambiguous_target", field: "target" }] },
    ),
    proposalV2(
      3,
      {
        decision: "new",
        entityId: null,
        basis: null,
        p: 0.7,
        candidates: [
          { entityId: null, p: 0.7 },
          { entityId: uuid(6003), p: 0.2 },
        ],
      },
      { riskFlags: [{ kind: "new_entity", field: "target" }] },
    ),
    proposalV2(
      4,
      { decision: "none", entityId: null, basis: null, p: null, mention: null, candidates: [] },
      unflagged,
    ),
    proposalV2(5, {}, unflagged),
    reviewV2(5),
    proposalV2(6, {}, unflagged),
    proposalV2(7, {}, { ...unflagged, supersedes: uuid(3006) }),
    proposalV2(8, {}, unflagged),
    reviewV2(8),
    reopen(8, uuid(7008)),
    proposalV2(9, {}, unflagged),
    reviewV2(9, "rejected"),
    proposalV2(
      10,
      {
        decision: "new",
        entityId: null,
        basis: null,
        p: 0.8,
        candidates: [{ entityId: null, p: 0.8 }],
      },
      unflagged,
    ),
  ]),
  { proposals: proposalsProjection },
).proposals;

const client: ReviewRuleContext = { tierOf: anyFlagTier, from: "client" };
const session: ReviewRuleContext = { tierOf: anyFlagTier, from: "session" };

/**
 * The payload of a builder's review, checked against the latest schema (v3, which every writer
 * writes): the rules start past it.
 */
const payload = (body: EventBody) => ProposalReviewedV3.parse(body.payload);

const unattended = {
  input: "none",
  surface: "session",
  timing: { decisionMs: 0, handlingMs: 0 },
  by: { userId: REVIEWER.userId, auth: null },
};
const policyApproval = (n: number, extra: Record<string, unknown> = {}) =>
  reviewV2(n, "approved", {
    mode: "policy",
    policy: { id: uuid(0x9001), version: 1, rule: "notes" },
    ...unattended,
    ...extra,
  });
const systemReopen = (n: number, undoes: string, extra: Record<string, unknown> = {}) =>
  reopen(n, undoes, { mode: "system", reason: "flagged", ...unattended, ...extra });
const batch = { mode: "batch", batchId: uuid(0xba7c) };

/** What a reviewer saw, with `extra` over an unmarked card's. */
const seenWith = (extra: Record<string, unknown>) => ({
  tier: "none",
  fields: {},
  target: null,
  relinked: null,
  clip: "none",
  ...extra,
});
/** A deal's stage that moved in the CRM after the rep spoke: the 3-way card (Phase 5 WP12). */
const threeWay = {
  stage: { proposed: "negotiation", base: "appointmentscheduled", current: "contractsent" },
};
/** A field the CRM holds and that didn't move: two values, before and after. */
const twoWay = { stage: { proposed: "negotiation", base: "appointmentscheduled" } };

describe("checkReview accepts", () => {
  it.each<[string, EventBody, ReviewRuleContext]>([
    ["an approval of a linked record, as proposed", reviewV2(1), client],
    [
      "an approval choosing another of the record's candidates",
      reviewV2(1, "approved", { target: { entityId: uuid(6002) } }),
      client,
    ],
    [
      "a new record approved with the record offered at review time",
      reviewV2(10, "approved", {
        target: { entityId: uuid(6009) },
        seen: seenWith({
          relinked: uuid(6009),
          target: { entityId: null, offered: [uuid(6009), null] },
        }),
      }),
      client,
    ],
    [
      "a new record kept new, though a record was offered at review time",
      reviewV2(10, "approved", {
        target: { entityId: null },
        seen: seenWith({
          relinked: uuid(6009),
          target: { entityId: null, offered: [uuid(6009), null] },
        }),
      }),
      client,
    ],
    [
      "a 3-way card kept as the rep said it (Keep mine), on its own",
      reviewV2(1, "approved", { seen: seenWith({ fields: threeWay }) }),
      client,
    ],
    [
      "a 3-way card edited to the CRM's value (Keep the CRM's), on its own",
      reviewV2(1, "edited", {
        editDiff: { stage: { before: "negotiation", after: "contractsent" } },
        seen: seenWith({ fields: threeWay }),
      }),
      client,
    ],
    [
      "a batch's undo of a card whose CRM value moved after the batch",
      reopen(5, uuid(7005), { ...batch, seen: seenWith({ fields: threeWay }) }),
      client,
    ],
    ["an edit", reviewV2(1, "edited"), client],
    ["a rejection of an ask, with no record chosen", reviewV2(2, "rejected"), client],
    [
      "an ask settled with one of its candidates",
      reviewV2(2, "approved", { target: { entityId: uuid(6002) } }),
      client,
    ],
    [
      "an ask settled as a new record",
      reviewV2(2, "approved", { target: { entityId: null } }),
      client,
    ],
    ["a new record approved as proposed", reviewV2(3), client],
    [
      "a new record matched to a candidate instead",
      reviewV2(3, "edited", { target: { entityId: uuid(6003) } }),
      client,
    ],
    ["an undo of the latest review", reopen(5, uuid(7005)), client],
    ["a decision after a reopen", reviewV2(8, "approved", { reviewId: uuid(7208) }), client],
    ["a batch approval of an unmarked proposal", reviewV2(1, "approved", batch), client],
    [
      "a batch approval of an unmarked update whose CRM value didn't move",
      reviewV2(1, "approved", { ...batch, seen: seenWith({ fields: twoWay }) }),
      client,
    ],
    ["a batch undo", reopen(5, uuid(7005), batch), client],
    ["a policy's approval, from SessionDO", policyApproval(1), session],
    ["a reopen for a later flag, from SessionDO", systemReopen(5, uuid(7005)), session],
  ])("%s", (_, body, ctx) => {
    expect(checkReview(proposals, payload(body), ctx)).toEqual({ ok: true });
  });
});

describe("checkReview refuses", () => {
  it.each<[string, EventBody, ReviewRuleContext, ReviewRefusal]>([
    ["an ask approved without a record", reviewV2(2), client, "target_required"],
    [
      "an ask approved with a record it didn't offer",
      reviewV2(2, "approved", { target: { entityId: uuid(6009) } }),
      client,
      "target_not_offered",
    ],
    [
      "a link changed to a record it didn't offer",
      reviewV2(1, "approved", { target: { entityId: uuid(6003) } }),
      client,
      "target_not_offered",
    ],
    [
      "a new record linked to a record it didn't offer",
      reviewV2(3, "approved", { target: { entityId: uuid(6001) } }),
      client,
      "target_not_offered",
    ],
    ["an approval of a proposal with no record", reviewV2(4), client, "no_target"],
    ["an edit of a proposal with no record", reviewV2(4, "edited"), client, "no_target"],
    ["a reopen of the wrong review", reopen(5, uuid(7999)), client, "not_latest"],
    ["a reopen of a proposal never reviewed", reopen(1, uuid(7001)), client, "not_latest"],
    ["a reopen of a reopen", reopen(8, uuid(7108)), client, "nothing_to_reopen"],
    [
      "a reopen for a flag of a rejection",
      systemReopen(9, uuid(7009)),
      session,
      "nothing_to_reopen",
    ],
    ["an approval of an approved proposal", reviewV2(5), client, "not_proposed"],
    ["a rejection of a rejected proposal", reviewV2(9, "rejected"), client, "not_proposed"],
    ["a batch item with a marker", reviewV2(3, "approved", batch), client, "marked"],
    [
      "a batch item whose CRM value moved since the proposal (a 3-way card)",
      reviewV2(1, "approved", { ...batch, seen: seenWith({ fields: threeWay }) }),
      client,
      "marked",
    ],
    [
      "a batch item a record was offered on at review time",
      reviewV2(10, "approved", {
        ...batch,
        seen: seenWith({ relinked: uuid(6009), target: { entityId: null, offered: [] } }),
      }),
      client,
      "marked",
    ],
    [
      "a record claimed as offered at review time on a proposal that isn't new",
      reviewV2(1, "approved", {
        target: { entityId: uuid(6009) },
        seen: seenWith({ relinked: uuid(6009) }),
      }),
      client,
      "target_not_offered",
    ],
    [
      "an ask settled with a record claimed as offered at review time",
      reviewV2(2, "approved", {
        target: { entityId: uuid(6009) },
        seen: seenWith({ relinked: uuid(6009) }),
      }),
      client,
      "target_not_offered",
    ],
    [
      "a new record linked to a record other than the one offered at review time",
      reviewV2(10, "approved", {
        target: { entityId: uuid(6008) },
        seen: seenWith({ relinked: uuid(6009) }),
      }),
      client,
      "target_not_offered",
    ],
    [
      "a policy's approval of a card whose CRM value moved (it never sees one)",
      policyApproval(1, { seen: seenWith({ fields: threeWay }) }),
      session,
      "policy_excluded",
    ],
    [
      "a policy's approval of a record offered at review time (it never sees one)",
      policyApproval(1, { seen: seenWith({ relinked: uuid(6009) }) }),
      session,
      "policy_excluded",
    ],
    ["a policy review from a client", policyApproval(1), client, "machine_only"],
    ["a system review from a client", systemReopen(5, uuid(7005)), client, "machine_only"],
    ["a policy's approval of a marked proposal", policyApproval(3), session, "policy_excluded"],
    [
      "a policy's approval of a record that isn't linked",
      policyApproval(10),
      session,
      "policy_excluded",
    ],
    ["a policy's approval of a correction", policyApproval(7), session, "policy_excluded"],
    ["a review of a superseded proposal", reviewV2(6), client, "superseded"],
    ["a review of a proposal the session doesn't have", reviewV2(99), client, "unknown_proposal"],
    ["a person's review from SessionDO", reviewV2(1), session, "malformed"],
  ])("%s", (_, body, ctx, reason) => {
    expect(checkReview(proposals, payload(body), ctx)).toMatchObject({ ok: false, reason });
  });
});

describe("checkReview's shape rules, which the schema can't express", () => {
  const editDiff = { title: { before: "Send the deck", after: "Send the revised deck" } };
  it.each<[string, EventBody, ReviewRuleContext?]>([
    ["a batch review without a batch id", reviewV2(1, "approved", { mode: "batch" })],
    ["a batch id on a single review", reviewV2(1, "approved", { batchId: uuid(0xba7c) })],
    [
      "a policy on a person's review",
      reviewV2(1, "approved", { policy: { id: uuid(0x9001), version: 1, rule: "notes" } }),
    ],
    ["a reopen that undoes nothing", reopen(5, uuid(7005), { undoes: null })],
    ["an approval that undoes a review", reviewV2(1, "approved", { undoes: uuid(7005) })],
    ["a reopen with no reason", reopen(5, uuid(7005), { reason: null })],
    ["an approval with a reopen's reason", reviewV2(1, "approved", { reason: "undo" })],
    ["an edit with no diff", reviewV2(1, "edited", { editDiff: undefined })],
    ["an empty diff", reviewV2(1, "edited", { editDiff: {} })],
    ["an approval with a diff", reviewV2(1, "approved", { editDiff })],
    ["an approval with no sync time", reviewV2(1, "approved", { syncEligibleAt: null })],
    [
      "a rejection with a sync time",
      reviewV2(1, "rejected", { syncEligibleAt: "2026-11-10T19:16:30.000Z" }),
    ],
    [
      "a reopen with a sync time",
      reopen(5, uuid(7005), { syncEligibleAt: "2026-11-10T19:16:30.000Z" }),
    ],
    [
      "a rejection choosing a record",
      reviewV2(1, "rejected", { target: { entityId: uuid(6001) } }),
    ],
    ["a review that saw nothing", reviewV2(1, "approved", { seen: null })],
    ["a review with no input", reviewV2(1, "approved", { input: null })],
    ["a review from no surface", reviewV2(1, "approved", { surface: null })],
    ["a review by nobody", reviewV2(1, "approved", { by: null })],
    ["a reopen for a flag in a person's review", reopen(5, uuid(7005), { reason: "flagged" })],
    ["a reopen for a conflict in a person's review", reopen(5, uuid(7005), { reason: "conflict" })],
    [
      "a system reopen for a conflict, from SessionDO (only the sync writes one)",
      systemReopen(5, uuid(7005), { reason: "conflict" }),
      session,
    ],
    ["a batch edit", reviewV2(1, "edited", batch)],
    ["a person's review with no input", reviewV2(1, "approved", { input: "none" })],
    ["a person's review on SessionDO's surface", reviewV2(1, "approved", { surface: "session" })],
    [
      "a policy's rejection",
      policyApproval(1, { decision: "rejected", syncEligibleAt: null }),
      session,
    ],
    ["a system approval", reviewV2(1, "approved", { mode: "system", ...unattended }), session],
    ["a system reopen for an undo", systemReopen(5, uuid(7005), { reason: "undo" }), session],
    ["a policy's approval with a sign-in", policyApproval(1, { by: REVIEWER }), session],
    ["a policy's approval by keyboard", policyApproval(1, { input: "keyboard" }), session],
    ["a policy's approval in the inbox", policyApproval(1, { surface: "inbox" }), session],
    [
      "a policy's approval that took time",
      policyApproval(1, { timing: { decisionMs: 0, handlingMs: 5 } }),
      session,
    ],
  ])("refuses %s", (_, body, ctx = client) => {
    expect(checkReview(proposals, payload(body), ctx)).toMatchObject({
      ok: false,
      reason: "malformed",
    });
  });
});

describe("checkReview and the sync (Phase 6 WP1)", () => {
  /**
   * A sealed session's approved proposals, each at a point of its sync (job `uuid(0xa000 + n)`
   * syncs review `uuid(7000 + n)`):
   * 1. never synced;
   * 2. syncing;
   * 3. synced;
   * 4. failed, retryable;
   * 5. conflicted, and not reopened yet (the sync's reopen is checked against this state);
   * 6. conflicted, and the sync reopened it (review uuid(7306), the latest).
   */
  const synced6 = replay(
    sessionLog([
      started(),
      utterance(1),
      ...[1, 2, 3, 4, 5, 6].flatMap((n) => [proposalV2(n, {}, unflagged), reviewV2(n)]),
      sealed(),
      syncStarted(2),
      syncStarted(3),
      synced(3),
      syncStarted(4),
      syncFailed(4),
      syncStarted(5),
      syncConflicted(5),
      syncStarted(6),
      syncConflicted(6),
      syncReopen(6, uuid(7006)),
    ]),
    { proposals: proposalsProjection },
  ).proposals;
  const sync: ReviewRuleContext = { tierOf: anyFlagTier, from: "sync" };
  const undo = (n: number) => reopen(n, uuid(7000 + n));
  const flagReopen = (n: number) => systemReopen(n, uuid(7000 + n));

  it.each<[string, EventBody, ReviewRuleContext]>([
    ["the sync's reopen after a conflict for the latest review", syncReopen(5, uuid(7005)), sync],
    ["an undo of an approval whose sync failed", undo(4), client],
    ["an undo of an approval never synced", undo(1), client],
    [
      "a decision on a proposal a conflict reopened",
      reviewV2(6, "approved", { reviewId: uuid(7406) }),
      client,
    ],
    [
      "a rejection of a proposal a conflict reopened",
      reviewV2(6, "rejected", { reviewId: uuid(7406) }),
      client,
    ],
  ])("accepts %s", (_, body, ctx) => {
    expect(checkReview(synced6, payload(body), ctx)).toEqual({ ok: true });
  });

  it.each<[string, EventBody, ReviewRuleContext, ReviewRefusal]>([
    ["an undo while the proposal is syncing", undo(2), client, "syncing"],
    ["a reopen for a flag while it's syncing", flagReopen(2), session, "syncing"],
    ["an undo after it synced", undo(3), client, "synced"],
    ["the sync's reopen after it synced", syncReopen(3, uuid(7003)), sync, "synced"],
    [
      "the sync's reopen with no conflict before it",
      syncReopen(1, uuid(7001)),
      sync,
      "no_conflict",
    ],
    [
      "the sync's reopen after a failure, not a conflict",
      syncReopen(4, uuid(7004)),
      sync,
      "no_conflict",
    ],
    [
      "the sync's second reopen of one conflict",
      syncReopen(6, uuid(7306)),
      sync,
      "nothing_to_reopen",
    ],
    [
      "the sync's reopen naming a review no longer the latest",
      syncReopen(6, uuid(7006)),
      sync,
      "not_latest",
    ],
    [
      "an approval from the sync",
      reviewV2(1, "approved", { reviewId: uuid(7401) }),
      sync,
      "malformed",
    ],
    ["a reopen for a flag from the sync", flagReopen(5), sync, "malformed"],
    ["a person's undo sent as the sync", undo(5), sync, "malformed"],
    ["the sync's reopen sent by a client", syncReopen(5, uuid(7005)), client, "machine_only"],
    ["the sync's reopen written by SessionDO", syncReopen(5, uuid(7005)), session, "malformed"],
    [
      "an approval of a proposal whose sync failed",
      reviewV2(4, "approved", { reviewId: uuid(7404) }),
      client,
      "not_proposed",
    ],
    [
      "an edit of a synced proposal",
      reviewV2(3, "edited", { reviewId: uuid(7403) }),
      client,
      "not_proposed",
    ],
    [
      "a rejection of a syncing proposal",
      reviewV2(2, "rejected", { reviewId: uuid(7402) }),
      client,
      "not_proposed",
    ],
  ])("refuses %s", (_, body, ctx, reason) => {
    expect(checkReview(synced6, payload(body), ctx)).toMatchObject({ ok: false, reason });
  });

  it("refuses reapproval after a legacy reopen of a known partial failure", () => {
    const { proposals } = replay(
      sessionLog([
        started(),
        utterance(1),
        proposalV2(1, {}, unflagged),
        reviewV2(1),
        sealed(),
        syncStarted(1),
        syncFailed(1, { landed: [{ object: "task", id: "t1", url: null }] }),
        undo(1),
      ]),
      { proposals: proposalsProjection },
    );
    const approval = payload(reviewV2(1, "approved", { reviewId: uuid(7401) }));
    expect(checkReview(proposals, approval, client)).toMatchObject({
      ok: false,
      reason: "partially_synced",
    });
  });

  it("checks the sync's reopen against the state after its conflict, in the same append", () => {
    // Before the conflict is folded in, the reopen has no conflict to follow; after, it does.
    const syncing = replay(
      sessionLog([started(), proposalV2(1, {}, unflagged), reviewV2(1), sealed(), syncStarted(1)]),
      { proposals: proposalsProjection },
    ).proposals;
    expect(checkReview(syncing, payload(syncReopen(1, uuid(7001))), sync)).toMatchObject({
      ok: false,
      reason: "syncing",
    });
    const conflicted = replay(
      sessionLog([
        started(),
        proposalV2(1, {}, unflagged),
        reviewV2(1),
        sealed(),
        syncStarted(1),
        syncConflicted(1),
      ]),
      { proposals: proposalsProjection },
    ).proposals;
    expect(checkReview(conflicted, payload(syncReopen(1, uuid(7001))), sync)).toEqual({ ok: true });
  });
});

describe("checkReviews", () => {
  it("accepts one batch across proposals, each checked against the state before the request", () => {
    const reviews = [
      payload(reviewV2(1, "approved", batch)),
      payload(reviewV2(10, "approved", batch)),
    ];
    expect(checkReviews(proposals, reviews, client)).toEqual({ ok: true });
  });

  it("refuses a repeated review id, a repeated proposal, or two batches in one request", () => {
    const twiceById = [
      payload(reviewV2(1)),
      payload(reviewV2(10, "approved", { reviewId: uuid(7001) })),
    ];
    expect(checkReviews(proposals, twiceById, client)).toMatchObject({
      ok: false,
      index: 1,
      reason: "malformed",
      detail: "a review id appears twice",
    });
    const twiceByProposal = [
      payload(reviewV2(1)),
      payload(reviewV2(1, "rejected", { reviewId: uuid(7201) })),
    ];
    expect(checkReviews(proposals, twiceByProposal, client)).toMatchObject({
      index: 1,
      detail: "a proposal appears twice",
    });
    const twoBatches = [
      payload(reviewV2(1, "approved", batch)),
      payload(reviewV2(10, "approved", { ...batch, batchId: uuid(0xba7d) })),
    ];
    expect(checkReviews(proposals, twoBatches, client)).toMatchObject({
      index: 1,
      detail: "one request, one batch id",
    });
  });

  it("names the first review it refuses", () => {
    const reviews = [
      payload(reviewV2(1, "approved", batch)),
      payload(reviewV2(3, "approved", batch)),
    ];
    expect(checkReviews(proposals, reviews, client)).toMatchObject({
      ok: false,
      index: 1,
      reason: "marked",
    });
  });
});

describe("checkSnooze", () => {
  const snooze = (body: EventBody) => ProposalSnoozedV1.parse(body.payload);

  it("snoozes and wakes a proposed proposal", () => {
    expect(checkSnooze(proposals, snooze(snoozed(1)))).toEqual({ ok: true });
    expect(checkSnooze(proposals, snooze(snoozed(8, null)))).toEqual({ ok: true });
  });

  it.each<[string, EventBody, ReviewRefusal]>([
    ["a proposal the session doesn't have", snoozed(99), "unknown_proposal"],
    ["a superseded proposal", snoozed(6), "superseded"],
    ["a decided proposal", snoozed(5), "not_proposed"],
    ["a wake of a decided proposal", snoozed(9, null), "not_proposed"],
  ])("refuses %s", (_, body, reason) => {
    expect(checkSnooze(proposals, snooze(body))).toMatchObject({ ok: false, reason });
  });
});

describe("the tier function", () => {
  it("is passed in: these tests' stand-in counts any flag as a marker", () => {
    const [linked, ask] = proposals;
    if (!linked || !ask) throw new Error("missing proposals");
    expect(anyFlagTier(linked)).toEqual({ tier: "none" });
    expect(anyFlagTier(ask)).toEqual({ tier: "loud" });
  });

  it("takes WP4's shape, { tier, reasons, nameNote }, and decides what a batch may take", () => {
    const tierOf = (proposal: ProposalView) => ({
      tier: proposal.proposalId === uuid(3003) ? ("none" as const) : ("quiet" as const),
      reasons: [],
      nameNote: null,
    });
    const ctx: ReviewRuleContext = { tierOf, from: "client" };
    expect(checkReview(proposals, payload(reviewV2(3, "approved", batch)), ctx)).toEqual({
      ok: true,
    });
    expect(checkReview(proposals, payload(reviewV2(1, "approved", batch)), ctx)).toMatchObject({
      reason: "marked",
    });
  });
});
