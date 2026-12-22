// The three turns of Earshot's first real debrief (2026-12-21: Deepgram Nova-3, Groq
// openai/gpt-oss-20b), with the words, word confidences, and model answers its events recorded.
// The script read aloud is @earshot/evals' d018, against the demo CRM, so nothing here is a real
// person or company. None of the three cards was ready to accept, each for its own reason.
import { type EntityRef, ProposalCreatedV2, type UtteranceFinalV2 } from "@earshot/core";
import { companies, contacts, deals } from "@earshot/demo-crm";
import { buildLinkIndex } from "@earshot/understanding/link";
import { tierOf } from "@earshot/understanding/tiers";
import { describe, expect, it } from "vitest";
import type { ToolProposal } from "../src/schema";
import { type LinkSession, understand, understandTurn } from "../src/understand";
import { witnessTurn } from "../src/witness";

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

/** Coastal Power Systems, its deal, and its Allen Foster; Alan and Allan Foster work elsewhere. */
const COASTAL = "co_054";
const SITE_ROLLOUT = "deal_027";
const ALLEN = "ct_129";
const FOSTERS = ["ct_038", "ct_060", ALLEN];

type Heard = readonly [word: string, startMs: number, endMs: number, confidence: number];

function utterance(text: string, confidence: number, heard: readonly Heard[]): UtteranceFinalV2 {
  return {
    utteranceId: "01a1c6e5-0000-7000-8000-000000000001",
    text,
    confidence,
    startMs: heard[0]?.[1] ?? 0,
    endMs: heard.at(-1)?.[2] ?? 0,
    witness: "biased",
    words: heard.map(([w, startMs, endMs, conf]) => ({ w, startMs, endMs, confidence: conf })),
  };
}

const CLOSED = utterance(
  "Coastal power Systems in Atlanta. Alan Foster, their CEO, countersigned this... The site rollout this morning, so market closed to win.",
  0.8964146,
  [
    ["Coastal", 6773, 7413, 0.8848],
    ["power", 7413, 7813, 0.9854],
    ["Systems", 8073, 8313, 0.5513],
    ["in", 8313, 8553, 0.998],
    ["Atlanta.", 8553, 9433, 0.9583],
    ["Alan", 9433, 9993, 0.7095],
    ["Foster,", 9993, 10713, 0.9922],
    ["their", 10713, 10953, 0.9893],
    ["CEO,", 10953, 11753, 0.9514],
    ["countersigned", 11753, 12473, 0.894],
    ["this...", 12983, 13623, 0.8501],
    ["The", 14503, 14663, 1],
    ["site", 14663, 14983, 0.9951],
    ["rollout", 14983, 15383, 0.9482],
    ["this", 15383, 15623, 1],
    ["morning,", 15623, 16023, 0.7544],
    ["so", 16023, 16183, 1],
    ["market", 16183, 16663, 0.8345],
    ["closed", 16663, 17063, 0.5981],
    ["to", 17063, 17303, 0.936],
    ["win.", 17303, 17463, 0.9941],
  ],
);

const AMOUNT = utterance(
  "The final amount on the coastal rollout was 81,500 and after we dropped the training bundle.",
  0.9597,
  [
    ["The", 41063, 41463, 0.9668],
    ["final", 41463, 41863, 1],
    ["amount", 41863, 42263, 1],
    ["on", 42263, 42503, 1],
    ["the", 42503, 42583, 1],
    ["coastal", 42583, 43143, 0.6528],
    ["rollout", 43143, 43543, 0.9697],
    ["was", 43613, 43933, 1],
    ["81,500", 43933, 45933, 0.9998],
    ["and", 45933, 46253, 0.9668],
    ["after", 46663, 47223, 0.8481],
    ["we", 47223, 47463, 1],
    ["dropped", 47463, 47783, 0.9678],
    ["the", 47783, 47943, 1],
    ["training", 47943, 48343, 1],
    ["bundle.", 48343, 48743, 0.9834],
  ],
);

const PROMISE = utterance(
  "I promised Alan Foster an onboarding plan by the end of the week.",
  0.9426,
  [
    ["I", 64963, 65283, 0.9844],
    ["promised", 65283, 65923, 0.9951],
    ["Alan", 65923, 66323, 0.7988],
    ["Foster", 66323, 66723, 0.9961],
    ["an", 66723, 67043, 0.5298],
    ["onboarding", 67043, 67443, 0.998],
    ["plan", 67443, 67843, 1],
    ["by", 67843, 68083, 1],
    ["the", 68083, 68243, 0.998],
    ["end", 68243, 68403, 1],
    ["of", 68403, 68563, 1],
    ["the", 68563, 68723, 1],
    ["week.", 68723, 68883, 0.9531],
  ],
);

function card(draft: ToolProposal, said: UtteranceFinalV2, focusEntityId: string | null = null) {
  const session: LinkSession = { index: INDEX, focusEntityId, recent: [] };
  const proposal = understand(draft, { utterances: [said], session, ...CALL });
  if (!proposal) throw new Error("expected a proposal");
  return ProposalCreatedV2.parse({
    proposalId: "01a1c6e5-0000-7000-8000-000000000002",
    ...proposal,
  });
}

const asked = (proposal: ProposalCreatedV2) =>
  proposal.target.candidates.filter(({ p }) => p >= 0.05).map(({ entityId }) => entityId);
const lowConfidence = (proposal: ProposalCreatedV2) =>
  proposal.riskFlags.filter(({ kind }) => kind === "low_confidence").map(({ field }) => field);

describe('"I promised Alan Foster an onboarding plan by the end of the week."', () => {
  const answer: ToolProposal = {
    type: "commitment",
    target: null,
    fields: {
      text: { value: PROMISE.text, quote: PROMISE.text },
      counterpart: { value: "Alan Foster", quote: "Alan Foster" },
      dueDate: { value: "2026-12-23", quote: "by the end of the week" },
    },
  };

  it("asks which Foster with no account open", () => {
    const proposal = card(answer, PROMISE);
    expect(proposal.target).toMatchObject({
      decision: "ask",
      entityId: null,
      kind: "contact",
      mention: { quote: "Alan Foster" },
    });
    expect(asked(proposal).sort()).toEqual(FOSTERS);
    expect(proposal.riskFlags).toContainEqual({ kind: "ambiguous_target", field: "target" });
  });

  it("links Allen Foster, not the account, with Coastal Power Systems open", () => {
    const proposal = card(answer, PROMISE, COASTAL);
    expect(proposal.target).toMatchObject({ decision: "linked", entityId: ALLEN, kind: "contact" });
    expect(proposal.riskFlags).not.toContainEqual({ kind: "implied_target", field: "target" });
  });

  it("gives the second witness the name to reread", () => {
    const session = { index: INDEX, focusEntityId: COASTAL, recent: [] };
    const turn = understandTurn([answer], { utterances: [PROMISE], session, ...CALL });
    const [link] = turn.links;
    const [proposal] = turn.proposals;
    if (!link || !proposal) throw new Error("expected a link");
    const result = witnessTurn({
      links: [
        { proposalId: "01a1c6e5-0000-7000-8000-000000000002", target: proposal.target, ...link },
      ],
      utterances: [PROMISE],
      unbiased: { ...PROMISE, witness: "unbiased", words: undefined },
      session,
    });
    expect(result).toEqual({ flagged: [], compared: 1, unavailable: 0 });
  });

  it("keeps the date the words say, and has no doubt about the text over the word “an”", () => {
    const proposal = card(answer, PROMISE);
    expect(proposal.fields.dueDate?.value).toBe("2026-12-25");
    expect(lowConfidence(proposal)).toEqual([]);
  });
});

describe('"The final amount on the coastal rollout was 81,500 …"', () => {
  const answer = (amount: number): ToolProposal => ({
    type: "deal_update",
    target: { quote: "coastal rollout", kind: "deal", company: null },
    fields: { stage: null, amount: { value: amount, quote: AMOUNT.text }, closeDate: null },
  });

  it("has no low-confidence flag on an amount heard at 1.00", () => {
    const proposal = card(answer(81_500), AMOUNT);
    expect(proposal.fields.amount).toMatchObject({
      value: 81_500,
      evidence: { confidence: 0.9998 },
    });
    expect(lowConfidence(proposal)).toEqual([]);
  });

  it("still plays the whole quote", () => {
    expect(card(answer(81_500), AMOUNT).fields.amount?.evidence).toMatchObject({
      span: [0, AMOUNT.text.length],
      audioMs: [41063, 48743],
    });
  });

  it("still shows doubt about the number itself", () => {
    const words = AMOUNT.words?.map((word) =>
      word.w === "81,500" ? { ...word, confidence: 0.55 } : word,
    );
    expect(lowConfidence(card(answer(81_500), { ...AMOUNT, words }))).toEqual(["amount"]);
  });
});

describe('"… so market closed to win." (the rep said "so mark it closed won")', () => {
  const stage = (quote: string): ToolProposal => ({
    type: "deal_update",
    target: null,
    fields: { stage: { value: "Closed Won", quote }, amount: null, closeDate: null },
  });

  it("asks about a stage the words don't say, and never looks ready to accept", () => {
    const proposal = card(stage("market closed to win"), CLOSED);
    expect(proposal.fields.stage).toMatchObject({
      value: "Closed Won",
      norm: { readings: ["Closed Won", "Closed lost"] },
    });
    expect(proposal.riskFlags).toContainEqual({ kind: "ambiguous_value", field: "stage" });
    expect(tierOf(proposal)).toMatchObject({ tier: "loud" });
  });

  it("finds the deal by the company the turn names, with or without the account open", () => {
    for (const focus of [null, COASTAL]) {
      const { target } = card(stage("market closed to win"), CLOSED, focus);
      expect(target).toMatchObject({ decision: "linked", entityId: SITE_ROLLOUT });
    }
  });

  it("gives the note the model really wrote its record", () => {
    const answer: ToolProposal = {
      type: "note",
      target: null,
      fields: { body: { value: CLOSED.text, quote: CLOSED.text } },
    };
    const proposal = card(answer, CLOSED);
    expect(proposal.target).toMatchObject({ decision: "linked", entityId: ALLEN });
    expect(proposal.riskFlags).toContainEqual({ kind: "link_uncertain", field: "target" });
  });
});
