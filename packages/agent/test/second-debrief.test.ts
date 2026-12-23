// The owner's second real debrief (2026-12-21), d018 read aloud again with Coastal Power Systems
// open, as Deepgram heard it. "Closed won" ended up in a note, and "Coastal rollout" asked which
// deal it was though the account was open. The demo CRM, so no real person or company.
import { type EntityRef, ProposalCreatedV2, type UtteranceFinalV2 } from "@earshot/core";
import { companies, contacts, deals } from "@earshot/demo-crm";
import { buildLinkIndex } from "@earshot/understanding/link";
import { tierOf } from "@earshot/understanding/tiers";
import { describe, expect, it } from "vitest";
import { materializeDeviceTurn } from "../src/device";
import type { ToolProposal } from "../src/schema";
import { understandTurn } from "../src/understand";

const ENTITIES: readonly EntityRef[] = [
  ...companies.map((row) => ({
    id: row.id,
    kind: "company" as const,
    name: row.name,
    aliases: row.aliases,
  })),
  ...contacts.map((row) => ({
    id: row.id,
    kind: "contact" as const,
    name: `${row.firstName} ${row.lastName}`,
    aliases: [],
    parentId: row.companyId,
  })),
  ...deals.map((row) => ({
    id: row.id,
    kind: "deal" as const,
    name: row.name,
    aliases: [],
    parentId: row.companyId,
  })),
];
const INDEX = buildLinkIndex(ENTITIES);
const CALL = { callTime: "2026-12-22T03:34:57.835Z", timeZone: "America/Los_Angeles" };
const COASTAL = "co_054";
const SITE_ROLLOUT = "deal_027";
const PIER_EXPANSION = "deal_037";
/** Akme Dynamics, which has a "Site rollout" of its own. */
const AKME = "co_044";

const CLOSED = "Counter signed the site rollout this morning. So market closed won.";
const AMOUNT =
  "The final amount on the Coastal rollout was 81,500 after we dropped the training bundle.";

function utterances(...texts: string[]): UtteranceFinalV2[] {
  return texts.map((text, index) => ({
    utteranceId: `01a1c6e5-0000-7000-8000-00000000000${index + 1}`,
    text,
    confidence: 0.95,
    startMs: index * 10_000,
    endMs: index * 10_000 + 6_000,
    witness: "biased",
  }));
}

function turn(
  drafts: readonly ToolProposal[],
  said: string | string[],
  focusEntityId: string | null = COASTAL,
): ProposalCreatedV2[] {
  const { proposals, links } = understandTurn(drafts, {
    utterances: utterances(...[said].flat()),
    session: { index: INDEX, focusEntityId, recent: [] },
    ...CALL,
  });
  expect(links).toHaveLength(proposals.length);
  return proposals.map((proposal) =>
    ProposalCreatedV2.parse({ proposalId: "01a1c6e5-0000-7000-8000-0000000000aa", ...proposal }),
  );
}

const note = (body: string, quote = body): ToolProposal => ({
  type: "note",
  target: null,
  fields: { body: { value: body, quote } },
});
const update = (
  fields: Partial<Extract<ToolProposal, { type: "deal_update" }>["fields"]>,
): ToolProposal => ({
  type: "deal_update",
  target: null,
  fields: { stage: null, amount: null, closeDate: null, ...fields },
});

describe('"Counter signed the site rollout this morning. So market closed won."', () => {
  it("asks about the stage in place of the note the model wrote", () => {
    const proposals = turn([note(CLOSED)], CLOSED);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      type: "deal_update",
      target: { decision: "linked", entityId: SITE_ROLLOUT },
      fields: { stage: { value: "Closed won", norm: { readings: ["Closed won"] } } },
    });
    const [question] = proposals;
    if (!question) throw new Error("expected a question");
    expect(question.fields.stage?.evidence.span).toEqual([0, CLOSED.length]);
    // Loud: "accept all" and policies leave it alone.
    expect(tierOf(question)).toMatchObject({
      tier: "loud",
      reasons: expect.arrayContaining([{ tier: "loud", kind: "ambiguous_value", field: "stage" }]),
    });
  });

  it("asks when the note repeats the last sentence alone, or the pause cut the two apart", () => {
    const [first = "", second = ""] = CLOSED.split(/(?<=\.) /u);
    expect(turn([note("So market closed won.")], CLOSED).map(({ type }) => type)).toEqual([
      "deal_update",
    ]);
    expect(turn([note(second)], [first, second]).map(({ type }) => type)).toEqual(["deal_update"]);
  });

  it("asks when the model proposed nothing", () => {
    expect(turn([], CLOSED)).toMatchObject([{ fields: { stage: { value: "Closed won" } } }]);
  });

  it("still asks when nothing says which deal", () => {
    expect(turn([], "So market closed won.", null)).toMatchObject([
      { type: "deal_update", target: { decision: "none", entityId: null } },
    ]);
  });

  it("leaves a stage the model proposed alone, without the note that repeats it", () => {
    const stage = { value: "Closed won", quote: "closed won" };
    const proposals = turn([update({ stage }), note(CLOSED)], CLOSED);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]?.fields.stage?.norm).toBeUndefined();
    expect(proposals[0]?.riskFlags.map(({ kind }) => kind)).not.toContain("ambiguous_value");
  });

  it("keeps a note that says more", () => {
    const said = "Legal is worried about the liability cap. So market closed won, I guess.";
    const more = note("Legal is worried about the liability cap");
    expect(turn([more], said).map(({ type }) => type)).toEqual(["note", "deal_update"]);
  });

  it("asks apart from a deal update that left the stage out", () => {
    const said = "The Coastal rollout came in at 81,500, so market closed won.";
    const proposals = turn([update({ amount: { value: 81_500, quote: "81,500" } })], said);
    expect(proposals.map(({ fields }) => Object.keys(fields))).toEqual([["amount"], ["stage"]]);
    expect(proposals.map(({ target }) => target.entityId)).toEqual([SITE_ROLLOUT, SITE_ROLLOUT]);
  });

  it("asks about a stage whose quote isn't in the turn", () => {
    const stage = { value: "Closed won", quote: "mark it closed won" };
    expect(turn([update({ stage })], CLOSED)).toMatchObject([
      { fields: { stage: { norm: { readings: ["Closed won"] } } } },
    ]);
  });

  it("asks when the model proposed only a stage the rep took back", () => {
    const said = "The site rollout is contract sent, no, closed won.";
    const stage = { value: "Contract sent", quote: "contract sent" };
    const [, question, ...rest] = turn([update({ stage })], said);
    expect(rest).toEqual([]);
    expect(question?.fields.stage).toMatchObject({
      value: "Closed won",
      norm: { readings: ["Closed won"] },
    });
  });

  it("asks nothing about an earlier stage when the last one is proposed", () => {
    const said = "The contract sent last week came back signed, so market closed won.";
    const stage = { value: "Closed Won", quote: "closed won" };
    expect(turn([update({ stage })], said)).toHaveLength(1);
  });

  it("never lends the question another deal's record", () => {
    const amount = { value: 81_500, quote: "81,500" };
    const target = { quote: "Coastal rollout", kind: "deal" as const, company: null };
    const other = { ...update({ amount }), target } as ToolProposal;
    const said = "The Coastal rollout came in at 81,500. Pier Logistics is closed won.";
    const [, question] = turn([other], said);
    expect(question?.target).toMatchObject({ mention: { quote: "Pier Logistics" } });
    expect(question?.target.entityId).toBe(PIER_EXPANSION);
  });

  it("offers each stage said, the last one first", () => {
    const [question] = turn([], "Contract sent. Actually, market closed won.");
    expect(question?.fields.stage?.norm?.readings).toEqual(["Closed won", "Contract sent"]);
  });

  it.each([
    "The site rollout isn't closed won yet.",
    "I'll send the plan once it's closed won.",
    "Keep the site rollout at contract sent.",
  ])("asks nothing about “%s”", (said) => {
    expect(turn([note(said)], said).map(({ type }) => type)).toEqual(["note"]);
  });

  it("asks nothing when the model's answer failed", () => {
    const result = materializeDeviceTurn({
      turnId: "01a1c6e5-0000-7000-8000-0000000000bb",
      utterances: utterances(CLOSED),
      session: { index: INDEX, focusEntityId: COASTAL, recent: [] },
      ...CALL,
      llm: { provider: "groq", model: "openai/gpt-oss-20b" },
      result: {
        status: "error",
        error: "timeout",
        attempts: 1,
        latencyMs: 10,
        usage: {
          inputTokens: 0,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
        },
        inputHash: "0".repeat(64),
      },
    });
    expect(result.failure).not.toBeNull();
    expect(result.proposals).toEqual([]);
  });
});

describe('"The final amount on the Coastal rollout was 81,500 …"', () => {
  const answer: ToolProposal = {
    type: "deal_update",
    target: { quote: "Coastal rollout", kind: "deal", company: null },
    fields: { stage: null, amount: { value: 81_500, quote: "81,500" }, closeDate: null },
  };

  it("links the open account's one deal, marked as matched in context", () => {
    const [card] = turn([answer], AMOUNT);
    if (!card) throw new Error("expected a card");
    expect(card.target).toMatchObject({
      decision: "linked",
      entityId: SITE_ROLLOUT,
      basis: "context",
    });
    expect(tierOf(card)).toMatchObject({ tier: "quiet", nameNote: "context" });
  });

  // Coastal has one deal, so its name is enough (ADR-0070). These two asked until then.
  it("links it when a word isn't in the deal's name", () => {
    const said = "The final amount on the Coastal rollup was 81,500.";
    const misheard = { ...answer, target: { ...answer.target, quote: "Coastal rollup" } };
    const [card] = turn([misheard as ToolProposal], said);
    expect(card?.target).toMatchObject({ decision: "linked", entityId: SITE_ROLLOUT });
    expect(card?.riskFlags).toContainEqual({ kind: "link_uncertain", field: "target" });
  });

  it("links it with no account open, or one with a site rollout of its own", () => {
    for (const focus of [null, AKME]) {
      const [card] = turn([answer], AMOUNT, focus);
      expect(card?.target).toMatchObject({ decision: "linked", entityId: SITE_ROLLOUT });
      expect(card?.riskFlags).toContainEqual({ kind: "link_uncertain", field: "target" });
    }
  });

  it("still asks when the company isn't one the CRM holds word for word", () => {
    const said = "The final amount on the Costel rollup was 81,500.";
    const misheard = { ...answer, target: { ...answer.target, quote: "Costel rollup" } };
    expect(turn([misheard as ToolProposal], said)[0]?.target.entityId).toBeNull();
  });
});
