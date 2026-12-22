import type { EventEnvelope } from "@earshot/core";
import { describe, expect, it } from "vitest";
import {
  type ActualProposal,
  type ActualTurn,
  DEBRIEFS,
  type DebriefScript,
  debrief,
  type ExpectedProposal,
  expectedDecision,
  turnTranscript,
  usageFromEvents,
} from "../src";
import {
  forDay,
  LIVE_RUN_SCRIPT,
  liveRunMarkdown,
  matchTurn,
  scoreDebrief,
} from "../src/understanding";

const script = debrief(LIVE_RUN_SCRIPT);
const uuid = (n: number) => `01a1c6e0-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;

/** The session a perfect run of `source` would leave, with each target linked. */
function perfect(source: DebriefScript): ActualTurn[] {
  return source.turns.map((turn, index) => ({
    turnId: uuid(index),
    transcript: turnTranscript(turn),
    outcome: turn.expect.length > 0 ? "proposals" : "nothing_to_propose",
    proposals: turn.expect.map((expected) => ({
      type: expected.type,
      targetEntityId: expected.target.id,
      decision: expectedDecision(expected),
      candidates: expected.target.id === null ? [] : [expected.target.id],
      fields: Object.fromEntries(
        Object.entries(expected.fields).map(([name, field]) => [name, { value: field?.value }]),
      ),
      askedByWitness: null,
    })),
    latency: null,
  }));
}

/** `perfect`, with one suggestion of one turn changed. */
function changed(turn: number, change: Partial<ActualProposal>): ActualTurn[] {
  return perfect(script).map((actual, index) =>
    index === turn
      ? { ...actual, proposals: actual.proposals.map((proposal) => ({ ...proposal, ...change })) }
      : actual,
  );
}

const score = (turns: ActualTurn[]) => scoreDebrief(script.turns, turns).score;

describe("scoreDebrief", () => {
  it("scores a perfect run", () => {
    expect(score(perfect(script))).toMatchObject({
      expected: 3,
      right: 3,
      asked: 0,
      wrong: 0,
      missed: 0,
      wrongAccounts: 0,
      accountsDecided: 3,
      wordErrors: 0,
    });
  });

  it("tells a question that offers the right record from one that doesn't", () => {
    const ask = { decision: "ask" as const, targetEntityId: null };
    const offered = score(changed(0, { ...ask, candidates: ["deal_001", "deal_027"] }));
    expect(offered).toMatchObject({ right: 2, asked: 1, wrong: 0, accountsDecided: 2 });
    const not = score(changed(0, { ...ask, candidates: ["deal_001", "deal_002"] }));
    expect(not).toMatchObject({ right: 2, asked: 0, wrong: 1, wrongAccounts: 0 });
  });

  it("counts a right link where the script expects a question", () => {
    const asking = DEBRIEFS.flatMap((source) =>
      source.turns.filter((turn) =>
        turn.expect.some(({ target }) => target.decision === "ask" && target.id !== null),
      ),
    ).slice(0, 1);
    const linked = perfect({ ...script, turns: asking }).map((turn) => ({
      ...turn,
      proposals: turn.proposals.map((proposal) => ({ ...proposal, decision: "linked" as const })),
    }));
    expect(asking).toHaveLength(1);
    expect(scoreDebrief(asking, linked).score).toMatchObject({ asked: 0, wrong: 0, missed: 0 });
  });

  it("counts a wrong field, an extra suggestion, and a missed one", () => {
    expect(score(changed(1, { fields: { amount: { value: 81000 } } }))).toMatchObject({
      right: 2,
      wrong: 1,
      missed: 0,
    });
    const turns = perfect(script);
    const extra = turns.map((turn, index) =>
      index === 3 ? { ...turn, proposals: turns[0]?.proposals ?? [] } : turn,
    );
    expect(score(extra)).toMatchObject({ right: 3, wrong: 1, missed: 0 });
    expect(score(turns.slice(0, 2))).toMatchObject({ right: 2, wrong: 0, missed: 1 });
  });

  it("counts a wrong account before and after the second witness", () => {
    const wrong = { targetEntityId: "deal_001", candidates: ["deal_001"] };
    expect(score(changed(0, wrong))).toMatchObject({
      wrongAccounts: 1,
      wrongAccountsBeforeWitness: 1,
      wrong: 1,
    });
    expect(score(changed(0, { ...wrong, askedByWitness: ["deal_001", "deal_027"] }))).toMatchObject(
      { wrongAccounts: 0, wrongAccountsBeforeWitness: 1, asked: 1, wrong: 0 },
    );
  });
});

describe("matchTurn", () => {
  const updates = script.turns.flatMap((turn) => turn.expect).slice(0, 2);
  const stage = { type: "deal_update", fields: { stage: { value: "closed won" } } } as const;
  const amount = { type: "deal_update", fields: { amount: { value: 81_500 } } } as const;
  const other = { type: "deal_update", fields: { amount: { value: 18_500 } } } as const;

  it("pairs each expected suggestion with the card that fits it best", () => {
    // The first real debrief: the amount came back, and the stage never did.
    expect(matchTurn(updates, [amount])).toEqual([-1, 0]);
    expect(matchTurn(updates, [amount, stage])).toEqual([1, 0]);
    expect(matchTurn(updates, [other, amount])).toEqual([0, 1]);
  });

  it("weighs the pairs together, not one at a time", () => {
    const [closing, sum] = updates.map((update, index) => ({
      ...update,
      fields: index === 0 ? { closeDate: { value: "2026-12-24" } } : { amount: { value: 81_500 } },
    })) as [ExpectedProposal, ExpectedProposal];
    const wrongDate = {
      type: "deal_update",
      fields: { closeDate: { value: "2026-12-01" } },
    } as const;
    const rightDate = {
      type: "deal_update",
      fields: {
        closeDate: { value: "2026-12-24" },
        amount: { value: 1 },
        stage: { value: "closed won" },
      },
    } as const;
    // Alone, the closing date fits both cards equally. Only one order gets it right.
    expect(matchTurn([closing, sum], [wrongDate, rightDate])).toEqual([1, 0]);
  });

  it("keeps to the order when cards fit equally", () => {
    expect(matchTurn(updates.slice(1), [amount, amount])).toEqual([0]);
    expect(matchTurn(updates, [{ type: "note", fields: {} }])).toEqual([-1, -1]);
  });
});

describe("forDay", () => {
  it("counts the live run's spoken date from any day of the week", () => {
    const due = (day: string) =>
      forDay(script, `${day}T18:00:00.000Z`, "America/Los_Angeles")
        .turns.flatMap((turn) => turn.expect)
        .find((proposal) => proposal.type === "commitment")?.fields.dueDate?.value;
    // Monday 21 to Friday 25 December 2026.
    for (const day of ["21", "22", "23", "24", "25"]) {
      expect(due(`2026-12-${day}`), day).toBe("2026-12-25");
    }
    expect(due("2026-12-28")).toBe("2027-01-01");
  });
});

describe("liveRunMarkdown", () => {
  let seq = 0;
  const event = (type: string, payload: Record<string, unknown>) =>
    ({
      id: uuid(10_000 + ++seq),
      sessionId: uuid(1),
      seq,
      type,
      schemaVersion: 1,
      ts: "2026-12-22T01:17:00.000Z",
      payload,
    }) as unknown as EventEnvelope;

  function session(heard: readonly string[]): EventEnvelope[] {
    const model = { provider: "groq", model: "openai/gpt-oss-20b" };
    return [
      event("session.started", {
        providers: { speechToText: { provider: "deepgram", model: "nova-3" }, llm: model },
      }),
      ...heard.flatMap((text, n) => [
        event("utterance.final", { utteranceId: uuid(100 + n), text, turnId: uuid(200 + n) }),
        event("turn.completed", {
          turnId: uuid(200 + n),
          utteranceIds: [uuid(100 + n)],
          outcome: "nothing_to_propose",
          proposalIds: [],
        }),
        event("usage.recorded", {
          kind: "llm",
          inputTokens: 3_000,
          outputTokens: 100,
          costUsd: 0.0005,
        }),
      ]),
      event("recap.created", {}),
      event("usage.recorded", { kind: "stt", audioMs: 30_000, costUsd: 0.003 }),
    ];
  }
  const run = (events: readonly EventEnvelope[]) =>
    liveRunMarkdown(script, {
      events,
      targetIds: new Map(),
      startedAt: "2026-12-22T01:17:00.000Z",
      timeZone: "America/Los_Angeles",
    });

  it("reports the reader's own date, the costs, and what was missed", () => {
    const events = session(script.turns.map(turnTranscript));
    expect(usageFromEvents([...events, ...events])).toMatchObject({ llmCalls: 4, sttUsd: 0.003 });
    const report = run(events);
    expect(report).toContain("# Live run: d018, 2026-12-21");
    expect(report).toContain("(100%)");
    expect(report).toContain("0 right, 0 asked, 0 wrong, 3 missed, of 3 expected");
    expect(report).toContain("**Cost:** $0.0050 (speech $0.0030, model $0.0020)");
    expect(report).toContain("over 4 calls; the first took 3,000 in, 100 out");
    expect(report).toContain("| Deal update: 81500 | **missed**: no such suggestion |");
    expect(report).not.toContain("aren't saved yet");
  });

  it("never repeats what was heard, and compares other presses as one reading", () => {
    const whole = script.turns.map(turnTranscript).join(" ");
    const report = run(session([`${whole} My phone number is five five five.`]));
    expect(report).toContain("Heard in 1 turns instead of 4");
    expect(report).not.toMatch(/phone|five five/);
    expect(() => run(session([]))).toThrow(/Nothing was heard/);
  });
});
