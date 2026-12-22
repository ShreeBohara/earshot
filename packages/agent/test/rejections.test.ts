// Why a model answer was rejected, from the browser's call to the turn's `turn.completed` event
// (ADR-0060): the field and the rule, never a word the rep said or the model wrote. In the first
// real debrief a turn took two answers, and nothing recorded why.
import { DeviceProviderResult, ModelRejection, TurnCompletedV1 } from "@earshot/core";
import { buildLinkIndex } from "@earshot/understanding/link";
import { describe, expect, it, vi } from "vitest";
import { deviceModelCall } from "../src/browser";
import { materializeDeviceTurn } from "../src/device";
import { LLM_MODELS } from "../src/extractor";
import { rejectionsOf, submitProposalsInput } from "../src/schema";
import {
  DEMO_CALL_TIME,
  DEMO_TIME_ZONE,
  DEMO_UTTERANCES,
  groqAnswer,
} from "../src/testing/scenarios";

const TURN_ID = "01a1c6e5-0000-7000-8000-0000000000aa";
const SECRET_WORDS = "Zanzibar Holdings pays ninety";
const llm = { provider: "groq" as const, model: LLM_MODELS.groq };

const task = (extra: object = {}) => ({
  type: "task",
  target: null,
  fields: { title: { value: SECRET_WORDS, quote: SECRET_WORDS }, dueDate: null, ...extra },
});

/** Groq's 400 when a call doesn't fit the schema: the model's answer rides in the error. */
const refused = (generation: string) =>
  Response.json(
    { error: { message: SECRET_WORDS, code: "tool_use_failed", failed_generation: generation } },
    { status: 400 },
  );
const answered = (input: object) => Response.json(groqAnswer(input, { input: 40, output: 8 }).body);

async function turn(...responses: Response[]) {
  const fetch = vi.fn<typeof globalThis.fetch>();
  for (const response of responses) fetch.mockResolvedValueOnce(response);
  const utterances = DEMO_UTTERANCES.slice(0, 1);
  const result = await deviceModelCall({
    sessionId: "session",
    turnId: TURN_ID,
    llm,
    utterances,
    callTime: DEMO_CALL_TIME,
    timeZone: DEMO_TIME_ZONE,
    openAccount: null,
    key: async () => "device-canary",
    signal: new AbortController().signal,
    fetch,
  });
  const { completed } = materializeDeviceTurn({
    turnId: TURN_ID,
    utterances,
    session: { index: buildLinkIndex([]), focusEntityId: null, recent: [] },
    callTime: DEMO_CALL_TIME,
    timeZone: DEMO_TIME_ZONE,
    llm,
    result: DeviceProviderResult.parse(result),
  });
  return TurnCompletedV1.parse(completed);
}

const generation = (proposal: object) =>
  JSON.stringify({ name: "submit_proposals", arguments: { proposals: [proposal] } });

describe("a turn's rejected answers", () => {
  it("records the field and the rule when Groq refuses the first answer", async () => {
    const completed = await turn(
      refused(generation(task({ dueDate: { value: "Friday", quote: "Friday" } }))),
      answered({ proposals: [] }),
    );
    expect(completed).toMatchObject({ outcome: "nothing_to_propose", attempts: 2 });
    expect(completed.rejections).toEqual([
      { attempt: 1, by: "provider", field: "dueDate.value", rule: "bad_date" },
    ]);
  });

  it("records both when the turn fails twice, and never the words", async () => {
    const completed = await turn(
      refused(SECRET_WORDS),
      answered({
        proposals: [
          { ...task({ dueDate: { value: "Friday", quote: "x" } }), [SECRET_WORDS]: SECRET_WORDS },
        ],
      }),
    );
    expect(completed.outcome).toBe("invalid_output");
    expect(completed.rejections).toEqual([
      { attempt: 1, by: "provider", field: null, rule: "schema_mismatch" },
      { attempt: 2, by: "earshot", field: "proposals", rule: "unknown_field" },
      { attempt: 2, by: "earshot", field: "dueDate.value", rule: "bad_date" },
    ]);
    expect(JSON.stringify(completed)).not.toContain("Zanzibar");
  });

  it("numbers a later run's calls after the earlier ones", async () => {
    const completed = await turn(
      refused(SECRET_WORDS),
      Response.json({}, { status: 503 }),
      refused(SECRET_WORDS),
      answered({ proposals: [] }),
    );
    expect(completed.attempts).toBe(4);
    expect(completed.rejections?.map(({ attempt }) => attempt)).toEqual([1, 3]);
  });

  it("leaves the field off when nothing was rejected, as every older event does", async () => {
    expect(await turn(answered({ proposals: [] }))).not.toHaveProperty("rejections");
  });
});

describe("rejectionsOf", () => {
  const reasons = (input: unknown) => {
    const parsed = submitProposalsInput.safeParse(input);
    if (parsed.success) throw new Error("expected a rejection");
    return rejectionsOf(parsed.error, 1, "earshot").map((rejection) => {
      const { field, rule } = ModelRejection.parse(rejection);
      return `${field} ${rule}`;
    });
  };
  const deal = (fields: object, target: unknown = null) => ({
    proposals: [
      {
        type: "deal_update",
        target,
        fields: { stage: null, amount: null, closeDate: null, ...fields },
      },
    ],
  });

  it.each([
    ["no list", {}, "proposals missing"],
    ["a type there isn't", { proposals: [{ type: SECRET_WORDS }] }, "type not_allowed"],
    [
      "text for an amount",
      deal({ amount: { value: "81,500", quote: "x" } }),
      "amount.value wrong_type",
    ],
    ["a negative amount", deal({ amount: { value: -1, quote: "x" } }), "amount.value bad_number"],
    ["no quote", deal({ stage: { value: "Closed won" } }), "stage.quote missing"],
    [
      "a target of another kind",
      deal({}, { quote: "x", kind: "lead", company: null }),
      "target.kind not_allowed",
    ],
    [
      "a field left out",
      { proposals: [{ type: "note", target: null, fields: {} }] },
      "body missing",
    ],
    [
      "a long quote",
      deal({ stage: { value: "x", quote: "x".repeat(4_001) } }),
      "stage.quote too_long",
    ],
    ["too many", { proposals: Array.from({ length: 21 }, () => task()) }, "proposals too_many"],
  ])("names the field and the rule for %s", (_, input, expected) => {
    expect(reasons(input)).toEqual([expected]);
  });
});

describe("the contract", () => {
  const base = { attempt: 1, by: "earshot", rule: "other" };
  it("takes the tool's own field names and nothing else, so no words can ride in one", () => {
    for (const field of ["dueDate.value", "target.company.quote", "proposals", null]) {
      expect(ModelRejection.safeParse({ ...base, field }).success).toBe(true);
    }
    for (const field of [SECRET_WORDS, "Zanzibar", "dueDate.Zanzibar", "", "stage.value\n"]) {
      expect(ModelRejection.safeParse({ ...base, field }).success).toBe(false);
    }
  });
});
