// The writers' rules for corrections and follow-up skips (Phase 5 WP13; ADR-0038): which proposals
// take a correction, on which fields, and which questions a correction answers or a skip closes.

import type { ProposalFlaggedV1 } from "@earshot/core";
import { correctProposal } from "@earshot/understanding/correct";
import { buildLinkIndex } from "@earshot/understanding/link";
import { tierOf } from "@earshot/understanding/tiers";
import { describe, expect, it } from "vitest";
import {
  CORRECTION_LIMITS,
  carriedFlag,
  checkCorrection,
  checkFollowupSkip,
  checkReview,
  correctableFields,
  correctionBudget,
  correctionDepth,
  type ProposalView,
  policyRuleFor,
  proposalsProjection,
  replay,
} from "../src";
import {
  followupAsked,
  followupClosed,
  proposalFlagged,
  proposalV2,
  REVIEWER,
  reopen,
  reviewV2,
  sealed,
  sessionLog,
  started,
  syncConflicted,
  synced,
  syncFailed,
  syncReopen,
  syncStarted,
  utterance,
  utteranceV3,
  uuid,
} from "./helpers";

function proposalsOf(bodies: Parameters<typeof sessionLog>[0]): readonly ProposalView[] {
  return replay(sessionLog(bodies), { proposals: proposalsProjection }).proposals;
}

const correction = (n: number, of: number) => proposalV2(n, {}, { supersedes: uuid(3000 + of) });
const base = [started(), utterance(1), proposalV2(1)];

describe("correctableFields", () => {
  it("is the record, then the type's fields", () => {
    expect(correctableFields("task")).toEqual(["target", "title", "dueDate"]);
    expect(correctableFields("deal_update")).toEqual(["target", "stage", "amount", "closeDate"]);
    expect(correctableFields("contact")).toEqual([
      "target",
      "name",
      "title",
      "company",
      "email",
      "phone",
    ]);
  });
});

describe("checkCorrection", () => {
  it("takes the record or a field of a proposal still under review", () => {
    const proposals = proposalsOf(base);
    for (const field of ["target", "title", "dueDate"]) {
      expect(checkCorrection(proposals, { proposalId: uuid(3001), field })).toMatchObject({
        ok: true,
        answers: [],
      });
    }
  });

  it("refuses a field the type doesn't have, an unknown proposal, and a replaced one", () => {
    const proposals = proposalsOf(base);
    expect(checkCorrection(proposals, { proposalId: uuid(3001), field: "amount" })).toMatchObject({
      ok: false,
      reason: "malformed",
    });
    expect(checkCorrection(proposals, { proposalId: uuid(3009), field: "title" })).toMatchObject({
      ok: false,
      reason: "unknown_proposal",
    });
    const replaced = proposalsOf([...base, correction(2, 1)]);
    expect(checkCorrection(replaced, { proposalId: uuid(3001), field: "title" })).toMatchObject({
      ok: false,
      reason: "superseded",
    });
    // Its replacement takes one: a correction of a correction.
    expect(checkCorrection(replaced, { proposalId: uuid(3002), field: "title" }).ok).toBe(true);
  });

  it("refuses a decided proposal: a correction replaces one under review, never a decision", () => {
    for (const decision of ["approved", "edited", "rejected"] as const) {
      const proposals = proposalsOf([...base, reviewV2(1, decision)]);
      expect(checkCorrection(proposals, { proposalId: uuid(3001), field: "title" })).toMatchObject({
        ok: false,
        reason: "not_proposed",
      });
    }
  });

  it("refuses a proposal syncing to the CRM, or synced there (Phase 6 WP1)", () => {
    const approved = [...base, reviewV2(1), sealed()];
    const correct = (bodies: Parameters<typeof proposalsOf>[0]) =>
      checkCorrection(proposalsOf(bodies), { proposalId: uuid(3001), field: "title" });
    expect(correct([...approved, syncStarted(1)])).toMatchObject({ ok: false, reason: "syncing" });
    expect(correct([...approved, syncStarted(1), synced(1)])).toMatchObject({
      ok: false,
      reason: "synced",
    });
    // A failed sync leaves an approval, which a correction doesn't take until it's undone.
    expect(correct([...approved, syncStarted(1), syncFailed(1)])).toMatchObject({
      ok: false,
      reason: "not_proposed",
    });
    // Old logs can contain a manual reopen after a partial failure. They still replay,
    // but the next correction must not produce a new proposal with a new write marker.
    const partial = syncFailed(1, { landed: [{ object: "task", id: "t1", url: null }] });
    expect(correct([...approved, syncStarted(1), partial, reopen(1, uuid(7001))])).toMatchObject({
      ok: false,
      reason: "partially_synced",
    });
    // A conflict's reopen returns it to review, where a correction may replace it.
    const reopened = [...approved, syncStarted(1), syncConflicted(1), syncReopen(1, uuid(7001))];
    expect(correct(reopened).ok).toBe(true);
  });

  it("answers the question it names, and any other open one asking for the same field", () => {
    const proposals = proposalsOf([
      ...base,
      followupAsked(1, 1),
      followupAsked(2, 1, { field: "title", rule: "due_date", text: "What's the task?" }),
    ]);
    const answered = checkCorrection(proposals, {
      proposalId: uuid(3001),
      field: "dueDate",
      questionId: uuid(9001),
    });
    expect(answered.ok && answered.answers.map((question) => question.questionId)).toEqual([
      uuid(9001),
    ]);
    // Without naming it, a correction of the field still answers it.
    const unnamed = checkCorrection(proposals, { proposalId: uuid(3001), field: "dueDate" });
    expect(unnamed.ok && unnamed.answers.map((question) => question.questionId)).toEqual([
      uuid(9001),
    ]);
  });

  it("refuses a question that isn't the proposal's, is closed, or asks for another field", () => {
    const proposals = proposalsOf([
      ...base,
      proposalV2(2),
      followupAsked(1, 1),
      followupAsked(2, 2),
      followupClosed(2),
    ]);
    const check = (proposalId: string, field: string, questionId: string) =>
      checkCorrection(proposals, { proposalId, field, questionId });
    expect(check(uuid(3001), "dueDate", uuid(9009))).toMatchObject({
      reason: "unknown_question",
    });
    expect(check(uuid(3001), "dueDate", uuid(9002))).toMatchObject({
      reason: "unknown_question",
    });
    expect(check(uuid(3002), "dueDate", uuid(9002))).toMatchObject({ reason: "question_closed" });
    expect(check(uuid(3001), "title", uuid(9001))).toMatchObject({ reason: "malformed" });
  });

  it("finds a question that moved with its proposal's correction", () => {
    const proposals = proposalsOf([...base, followupAsked(1, 1), correction(2, 1)]);
    expect(
      checkCorrection(proposals, {
        proposalId: uuid(3002),
        field: "dueDate",
        questionId: uuid(9001),
      }).ok,
    ).toBe(true);
  });
});

describe("checkFollowupSkip", () => {
  it("closes an open question, wherever its corrections moved it", () => {
    expect(
      checkFollowupSkip(proposalsOf([...base, followupAsked(1, 1)]), uuid(9001)),
    ).toMatchObject({ ok: true, question: { questionId: uuid(9001), status: "open" } });
    const moved = proposalsOf([...base, followupAsked(1, 1), correction(2, 1)]);
    expect(checkFollowupSkip(moved, uuid(9001)).ok).toBe(true);
  });

  it("refuses an unknown question, and one already closed", () => {
    expect(checkFollowupSkip(proposalsOf(base), uuid(9001))).toMatchObject({
      ok: false,
      reason: "unknown_question",
    });
    const skipped = proposalsOf([...base, followupAsked(1, 1), followupClosed(1)]);
    expect(checkFollowupSkip(skipped, uuid(9001))).toMatchObject({
      ok: false,
      reason: "question_closed",
    });
  });
});

describe("a correction's proposal under the review rules (WP11 and WP12 kept true)", () => {
  // Proposal 1 links "Akme" to uuid(6001) by sound; the rep corrects it to the exact name.
  const index = buildLinkIndex([
    { id: uuid(6001), kind: "company", name: "Acme Dynamics", aliases: [] },
    { id: uuid(6002), kind: "company", name: "Atlas Freight", aliases: [] },
  ]);
  const original = proposalsOf(base)[0] as ProposalView;
  const corrected = correctProposal(
    original,
    "target",
    [{ utteranceId: uuid(2002), text: "Acme Dynamics", confidence: 1, startMs: 2000, endMs: 2000 }],
    {
      index,
      focusEntityId: null,
      recent: [],
      kinds: ["company", "contact", "deal"],
      callTime: "2026-11-10T19:15:00Z",
      timeZone: "UTC",
    },
  );
  if (!corrected.ok) throw new Error("refused");
  const proposals = proposalsOf([
    ...base,
    utteranceV3(2, "Acme Dynamics", "typed"),
    {
      type: "proposal.created",
      schemaVersion: 2,
      payload: { proposalId: uuid(3002), ...corrected.proposal },
    },
  ]);
  const replacement = proposals.find((p) => p.proposalId === uuid(3002)) as ProposalView;

  it("is unmarked once the right record is linked exactly", () => {
    expect(replacement.supersedes).toBe(uuid(3001));
    expect(replacement.target).toMatchObject({ decision: "linked", basis: "exact" });
    expect(tierOf(replacement).tier).toBe("none");
  });

  it("is never approved by a policy: it replaces another (WP11)", () => {
    const rules = { version: 1, autoApprove: [{ id: "tasks", type: "task", alwaysReview: [] }] };
    expect(policyRuleFor(replacement, rules as never, { tierOf })).toEqual({
      ok: false,
      reason: "supersedes",
    });
    const approval = reviewV2(2, "approved", {
      mode: "policy",
      policy: { id: uuid(9900), version: 1, rule: "tasks" },
      input: "none",
      surface: "session",
      timing: { decisionMs: 0, handlingMs: 0 },
      by: { userId: REVIEWER.userId, auth: null },
    }).payload;
    expect(checkReview(proposals, approval as never, { tierOf, from: "session" })).toMatchObject({
      ok: false,
      reason: "policy_excluded",
    });
  });

  it("stays out of a batch when its CRM value moved since (WP12), and joins one otherwise", () => {
    const batch = (seen: Record<string, unknown>) =>
      reviewV2(2, "approved", { mode: "batch", batchId: uuid(9901), seen }).payload;
    const plain = {
      tier: "none",
      fields: { title: { proposed: "Send the deck" } },
      target: null,
      relinked: null,
      clip: "none",
    };
    expect(checkReview(proposals, batch(plain) as never, { tierOf, from: "client" }).ok).toBe(true);
    const moved = {
      ...plain,
      fields: { title: { proposed: "Send the deck", base: "a", current: "b" } },
    };
    expect(checkReview(proposals, batch(moved) as never, { tierOf, from: "client" })).toMatchObject(
      {
        ok: false,
        reason: "marked",
      },
    );
  });

  it("leaves the proposal it replaced refusing every review", () => {
    expect(
      checkReview(proposals, reviewV2(1).payload as never, { tierOf, from: "client" }),
    ).toMatchObject({ ok: false, reason: "superseded" });
  });
});

describe("the correction limits (a security review's)", () => {
  it("refuses a card corrected the most times over, with a fixed reason", () => {
    expect(CORRECTION_LIMITS.maxDepth).toBe(5);
    const chain = [...base];
    for (let n = 2; n <= 6; n += 1) chain.push(correction(n, n - 1));
    const proposals = proposalsOf(chain);
    const last = proposals.find((p) => p.proposalId === uuid(3006)) as ProposalView;
    expect(correctionDepth(proposals, last)).toBe(5);
    expect(checkCorrection(proposals, { proposalId: uuid(3006), field: "title" })).toMatchObject({
      ok: false,
      reason: "too_deep",
    });
    // One step short of the cap still takes one.
    const shorter = proposalsOf(chain.slice(0, -1));
    expect(checkCorrection(shorter, { proposalId: uuid(3005), field: "title" }).ok).toBe(true);
  });

  it("counts a session's corrections in all and in the window, and its typed words", () => {
    const now = new Date("2026-11-10T19:30:00.000Z");
    const correctionAt = (ts: string) => ({ supersedes: uuid(3001), ts });
    const plain = { supersedes: null, ts: "2026-11-10T19:15:00.000Z" };
    const typed = (length: number) => ({ input: "typed", text: "x".repeat(length) });
    expect(correctionBudget({ proposals: [plain], utterances: [] }, now, 10)).toBeNull();
    const old = Array.from({ length: CORRECTION_LIMITS.perSession }, () =>
      correctionAt("2026-11-10T18:00:00.000Z"),
    );
    expect(correctionBudget({ proposals: old, utterances: [] }, now, 0)).toMatchObject({
      reason: "too_many",
    });
    const recent = Array.from({ length: CORRECTION_LIMITS.perWindow }, () =>
      correctionAt("2026-11-10T19:25:00.000Z"),
    );
    expect(correctionBudget({ proposals: recent, utterances: [] }, now, 0)).toMatchObject({
      reason: "too_many",
    });
    // Older than the window, they count only toward the session's total.
    expect(
      correctionBudget(
        { proposals: recent.map(() => correctionAt("2026-11-10T19:00:00.000Z")), utterances: [] },
        now,
        0,
      ),
    ).toBeNull();
    const full = { proposals: [], utterances: [typed(CORRECTION_LIMITS.typedCharsPerSession - 5)] };
    expect(correctionBudget(full, now, 5)).toBeNull();
    expect(correctionBudget(full, now, 6)).toMatchObject({ reason: "too_many" });
    // Speech doesn't count toward typed words.
    expect(
      correctionBudget(
        { proposals: [], utterances: [{ input: "speech", text: "x".repeat(30_000) }] },
        now,
        6,
      ),
    ).toBeNull();
  });
});

describe("carriedFlag: a late witness's flag on a corrected card (Codex on #67)", () => {
  const original = proposalV2(1);
  const { title } = (original.payload as { fields: Record<string, unknown> }).fields;
  const dueDate = {
    value: "2026-12-04",
    evidence: { utteranceId: uuid(2002), span: [8, 18], audioMs: [2000, 2000], confidence: 1 },
  };
  /** A correction that adds a due date: the record and the title stay as they were. */
  const dated = (n: number, of: number) =>
    proposalV2(n, {}, { supersedes: uuid(3000 + of), fields: { title, dueDate } });
  const downgrade = {
    decision: "ask",
    candidates: [
      { entityId: uuid(6001), p: 0.6 },
      { entityId: uuid(6002), p: 0.3 },
    ],
  };
  const flag = (extra: Record<string, unknown> = {}) =>
    proposalFlagged(1, { target: downgrade, ...extra }).payload as unknown as ProposalFlaggedV1;

  it("carries the flag, its downgrade, and its conflict to the card that kept the record", () => {
    const proposals = proposalsOf([
      ...base,
      utteranceV3(2, "make it the 4th", "typed"),
      dated(2, 1),
    ]);
    const late = flag({
      flags: [
        { kind: "witness_conflict", field: "target" },
        { kind: "low_confidence", field: "dueDate" },
        { kind: "low_confidence" },
      ],
    });
    const carried = carriedFlag(proposals, late);
    // Not the due date's flag: the correction changed it. The proposal's own flag stays.
    expect(carried).toEqual({
      ...late,
      proposalId: uuid(3002),
      flags: [{ kind: "witness_conflict", field: "target" }, { kind: "low_confidence" }],
    });
    // Folded, the replacement asks about its record, and shows the conflict.
    const after = replay(
      sessionLog([
        ...base,
        utteranceV3(2, "make it the 4th", "typed"),
        dated(2, 1),
        { type: "proposal.flagged", schemaVersion: 1, payload: late },
        { type: "proposal.flagged", schemaVersion: 1, payload: carried ?? late },
      ]),
      { proposals: proposalsProjection },
    ).proposals;
    expect(after.find((p) => p.proposalId === uuid(3002))).toMatchObject({
      status: "proposed",
      target: { decision: "ask" },
      conflicts: [late.conflict],
    });
  });

  it("follows a chain to the card that stands, and leaves a card that stands to its own flag", () => {
    const chain = [
      ...base,
      utteranceV3(2, "make it the 4th", "typed"),
      dated(2, 1),
      utteranceV3(3, "send the pricing", "typed"),
      proposalV2(
        3,
        {},
        {
          supersedes: uuid(3002),
          fields: {
            title: {
              value: "send the pricing",
              evidence: { ...dueDate.evidence, utteranceId: uuid(2003) },
            },
            dueDate,
          },
        },
      ),
    ];
    const carried = carriedFlag(proposalsOf(chain), flag());
    expect(carried).toMatchObject({ proposalId: uuid(3003), target: downgrade });
    expect(carriedFlag(proposalsOf(base), flag())).toBeNull();
  });

  it("carries nothing when the correction changed what the flag is about: the record", () => {
    const relinked = proposalV2(
      2,
      { entityId: uuid(6002), basis: "exact", p: 0.97 },
      { supersedes: uuid(3001) },
    );
    const proposals = proposalsOf([...base, utteranceV3(2, "Acme Labs", "typed"), relinked]);
    expect(carriedFlag(proposals, flag())).toBeNull();
    // A flag with a part that still holds carries that part alone.
    const mixed = flag({
      flags: [
        { kind: "witness_conflict", field: "target" },
        { kind: "low_confidence", field: "title" },
      ],
    });
    expect(carriedFlag(proposals, mixed)).toEqual({
      ...mixed,
      proposalId: uuid(3002),
      flags: [{ kind: "low_confidence", field: "title" }],
      target: null,
      conflict: null,
    });
  });
});
