// The model reader on /local/timeline (Phase 7 WP1; ADR 0057): the models a device can ask, and a
// checked answer as the panel shows it: the words beside each citation's quote and turn time, a
// derived answer marked, an abstention as "Earshot can't find this", a failure in fixed words.
import type { MemoryAnswer } from "@earshot/agent/memory";
import { answerQuestion } from "@earshot/agent/memory";
import { scriptedMemoryFetch } from "@earshot/agent/testing/device";
import type { StoredKeyMeta } from "@earshot/keys";
import type { TimelineSource } from "@earshot/understanding/timeline";
import { describe, expect, it } from "vitest";
import {
  answerMeta,
  failureText,
  modelAnswerView,
  modelChoices,
  NOT_FOUND,
  SCRIPTED_MODEL,
  utcWhen,
} from "@/lib/timeline/model-reader";

const key = (provider: StoredKeyMeta["provider"], label: string, last4: string): StoredKeyMeta => ({
  provider,
  label,
  last4,
  addedAt: "2027-01-01T00:00:00.000Z",
});

const ROWS: TimelineSource[] = [
  {
    id: "one",
    accountId: "Aster",
    sessionId: "session-one",
    utteranceId: "turn-one",
    recordedAt: "2027-01-31T23:00:00Z",
    text: "The pilot kickoff is April 17, 2027.",
  },
  {
    id: "two",
    accountId: "Aster",
    sessionId: "session-two",
    utteranceId: "turn-two",
    recordedAt: "2027-02-02T09:30:00.000Z",
    text: "The pilot kickoff moved to April 18, 2027.",
  },
];

function result(overrides: Partial<MemoryAnswer>): MemoryAnswer {
  return {
    provider: "groq",
    model: "openai/gpt-oss-120b",
    answer: null,
    trace: null,
    failure: null,
    context: { eligible: 2, selected: 2, overflow: false },
    usage: {
      inputTokens: 1234,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 210,
      reasoningTokens: 0,
    },
    costUsd: 0.000156,
    priceTable: "2026-12-01",
    attempts: 1,
    latencyMs: 800,
    ...overrides,
  };
}

describe("modelChoices", () => {
  it("offers one choice per LLM key on the device, labelled by key, and the scripted model only when asked", () => {
    const keys = [
      key("groq", "default", "a1b2"),
      key("assemblyai", "default", "c3d4"),
      key("anthropic", "work", "e5f6"),
    ];
    const choices = modelChoices(keys, false);
    expect(choices.map((choice) => [choice.value, choice.provider, choice.keyLabel])).toEqual([
      ["groq:default", "groq", "default"],
      ["anthropic:work", "anthropic", "work"],
    ]);
    expect(choices[0]?.label).toBe("Groq · gpt-oss-120b (key …a1b2)");
    expect(choices[1]?.label).toBe("Anthropic · Claude Haiku 5.5 (key “work” …e5f6)");
    expect(modelChoices([], false)).toEqual([]);
    const scripted = modelChoices([], true);
    expect(scripted).toHaveLength(1);
    expect(scripted[0]).toMatchObject({ value: SCRIPTED_MODEL, keyLabel: null, provider: "groq" });
  });
});

describe("modelAnswerView", () => {
  it("shows a kept answer beside each citation's quote and turn time, numbered as the evidence list", () => {
    const view = modelAnswerView(
      result({
        answer: {
          status: "answered",
          answer: "2027-04-18",
          derived: false,
          citations: [
            { sourceId: "two", quote: "kickoff moved to April 18, 2027", span: [10, 41] },
          ],
        },
      }),
      ROWS,
    );
    expect(view).toEqual({
      kind: "answered",
      text: "2027-04-18",
      derived: false,
      citations: [
        {
          sourceId: "two",
          number: 2,
          quote: "kickoff moved to April 18, 2027",
          recordedAt: "2027-02-02T09:30:00.000Z",
          when: "2027-02-02 09:30:00 UTC",
        },
      ],
      meta: "Groq · openai/gpt-oss-120b · 1,234 tokens in, 210 out · $0.0002",
    });
  });

  it("marks a derived answer", () => {
    const view = modelAnswerView(
      result({
        answer: {
          status: "answered",
          answer: "USD 1500",
          derived: true,
          citations: [
            { sourceId: "one", quote: "a", span: [0, 1] },
            { sourceId: "two", quote: "b", span: [0, 1] },
          ],
        },
      }),
      ROWS,
    );
    expect(view.kind === "answered" && view.derived).toBe(true);
  });

  it("says Earshot can't find it when the model or the checks abstained", () => {
    const view = modelAnswerView(
      result({ answer: { status: "abstained", answer: null, citations: [], derived: false } }),
      ROWS,
    );
    expect(view).toMatchObject({ kind: "abstained", text: NOT_FOUND });
    expect(NOT_FOUND).toBe("Earshot can’t find this in these debriefs.");
    // The account pages say whose debriefs.
    const mine = "Earshot can’t find this in your debriefs.";
    expect(
      modelAnswerView(
        result({ answer: { status: "abstained", answer: null, citations: [], derived: false } }),
        ROWS,
        mine,
      ),
    ).toMatchObject({ kind: "abstained", text: mine });
  });

  it("says why a call failed in fixed words, never the provider's", () => {
    const failed = modelAnswerView(
      result({ failure: { code: "rate_limited", detail: "http_429", retryAfterMs: 7_000 } }),
      ROWS,
    );
    expect(failed).toMatchObject({
      kind: "failed",
      text: "The provider is rate limiting this key. Try again in 7 s.",
    });
    expect(failureText({ code: "key_rejected", detail: "no_key" })).toContain("Settings → Keys");
    expect(failureText({ code: "key_rejected", detail: "http_401" })).toBe(
      "The provider rejected this device’s key.",
    );
    expect(failureText({ code: "provider_error", detail: "timeout" })).toBe(
      "The model didn’t answer in time.",
    );
    expect(failureText({ code: "invalid_output", detail: "validation_failed_twice" })).toContain(
      "validation twice",
    );
    expect(answerMeta(result({ attempts: 0 }))).toBe("Groq · openai/gpt-oss-120b · not asked");
  });

  it("writes a source's time as the evidence list does", () => {
    expect(utcWhen("2027-01-31T23:00:00Z")).toBe("2027-01-31 23:00:00 UTC");
    expect(utcWhen("2027-01-31T23:00:00.000Z")).toBe("2027-01-31 23:00:00 UTC");
    expect(utcWhen("2027-01-31T23:00:00.000000001Z")).toBe("2027-01-31 23:00:00.000000001 UTC");
  });

  it("shows what the reader returns, end to end on the scripted model", async () => {
    const fetch = scriptedMemoryFetch({ provider: "groq" }) as typeof globalThis.fetch;
    const answered = await answerQuestion({
      sources: ROWS,
      accountId: "Aster",
      asOf: "2027-02-03T00:00:00Z",
      question: "When did the pilot kickoff move to?",
      provider: "groq",
      apiKey: ["scripted", "placeholder", "key"].join("-"),
      fetch,
      signal: new AbortController().signal,
    });
    const view = modelAnswerView(answered, ROWS);
    expect(view.kind).toBe("answered");
    if (view.kind !== "answered") return;
    expect(view.citations).toHaveLength(1);
    const [citation] = view.citations;
    expect(citation?.number).toBe(2);
    expect(ROWS[1]?.text).toContain(citation?.quote ?? "?");
  });
});
