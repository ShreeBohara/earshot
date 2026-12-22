import { deviceInputHash } from "@earshot/core";
import { describe, expect, it, vi } from "vitest";
import { deviceModelCall } from "../src/browser";
import { retryAfterFromMessage } from "../src/errors";
import { LLM_MODELS } from "../src/extractor";
import { RATE_LIMIT_WAIT } from "../src/retry";
import {
  anthropicToolUse,
  DEMO_CALL_TIME,
  DEMO_TIME_ZONE,
  DEMO_UTTERANCES,
  groqAnswer,
  groqText,
  groqToolCall,
} from "../src/testing/scenarios";

const secret = "device-canary-for-this-call";
const input = {
  sessionId: "session",
  turnId: "turn",
  utterances: DEMO_UTTERANCES.slice(0, 1),
  callTime: DEMO_CALL_TIME,
  timeZone: DEMO_TIME_ZONE,
  openAccount: null,
  key: async () => secret,
  signal: new AbortController().signal,
};
describe("fixed device destinations", () => {
  it.each(["anthropic", "groq"] as const)(
    "sends only to %s with no redirects, preserves token accounting and binds its raw tool arguments to the turn",
    async (provider) => {
      const llm = { provider, model: LLM_MODELS[provider] };
      const body = (provider === "anthropic" ? anthropicToolUse : groqAnswer)(
        { proposals: [] },
        { input: 40, output: 8 },
      );
      const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
        const req = new Request(url, init);
        expect(req.url).toBe(
          provider === "anthropic"
            ? "https://api.anthropic.com/v1/messages"
            : "https://api.groq.com/openai/v1/chat/completions",
        );
        expect(req.redirect).toBe("error");
        expect(req.credentials).toBe("omit");
        expect(req.referrerPolicy).toBe("no-referrer");
        expect(req.headers.get(provider === "anthropic" ? "x-api-key" : "authorization")).toBe(
          provider === "anthropic" ? secret : `Bearer ${secret}`,
        );
        expect(await req.text()).not.toContain(secret);
        return Response.json(body.body);
      });
      const result = await deviceModelCall({ ...input, llm, fetch });
      expect(result).toMatchObject({
        status: "ok",
        draftJson: JSON.stringify({ proposals: [] }),
        attempts: 1,
        inputHash: await deviceInputHash({ ...input, llm }),
        usage: { inputTokens: 40, outputTokens: 8 },
      });
      expect(result).not.toHaveProperty("costUsd");
      expect(JSON.stringify(result)).not.toContain(secret);
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
  it.each(["turn", "recap"] as const)(
    "retries a recoverable %s before reporting the result",
    async (kind) => {
      const llm = { provider: "anthropic" as const, model: LLM_MODELS.anthropic };
      const recap = {
        sentences: [{ kind: "headline", text: "Done", quotes: ["Done"] }],
        lens: null,
      };
      const response = anthropicToolUse(
        kind === "turn" ? { proposals: [] } : recap,
        { input: 12, output: 5 },
        "recovered",
        kind === "turn" ? "submit_proposals" : "submit_recap",
      );
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          Response.json({}, { status: 429, headers: { "retry-after-ms": "35" } }),
        )
        .mockResolvedValueOnce(Response.json(response.body));
      const started = performance.now();
      const args = kind === "turn" ? input : { ...input, turnId: null, lens: null, proposals: [] };
      const result = await deviceModelCall({ ...args, llm, fetch });
      expect(result).toMatchObject({
        status: "ok",
        attempts: 2,
        usage: { inputTokens: 12, outputTokens: 5 },
      });
      expect(performance.now() - started).toBeGreaterThanOrEqual(30);
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );
  it.each([
    [429, "rate_limited"],
    [401, "key_rejected"],
  ] as const)("stops after a %s whose retry is disallowed", async (status, error) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({}, { status, headers: { "retry-after": "300" } }),
    );
    const result = await deviceModelCall({
      ...input,
      llm: { provider: "anthropic", model: LLM_MODELS.anthropic },
      fetch,
    });
    expect(result).toMatchObject({ status: "error", error, attempts: 1 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("reduces a failed browser call to a fixed error and sends no provider response text", async () => {
    const fetch = vi.fn(async () => {
      throw Error(secret);
    });
    const result = await deviceModelCall({
      ...input,
      llm: { provider: "groq", model: LLM_MODELS.groq },
      fetch,
    });
    expect(result).toMatchObject({ status: "error", error: "provider_error" });
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});

describe("a provider's rate limit", () => {
  const llm = { provider: "groq" as const, model: LLM_MODELS.groq };
  /** Groq's 429, whose Retry-After a browser can't read: the wait is only in the message. */
  const limited = (message: string) => () =>
    Response.json({ error: { message, code: "rate_limit_exceeded" } }, { status: 429 });
  const answered = () =>
    Response.json(groqAnswer({ proposals: [] }, { input: 40, output: 8 }).body);
  const run = async (answers: (() => Response)[], over: Partial<typeof input> = {}) => {
    const waits: (number | null)[] = [];
    const slept: number[] = [];
    let call = 0;
    const bodies: string[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      bodies.push(await new Request(url, init).text());
      const answer = answers[Math.min(call++, answers.length - 1)];
      if (!answer) throw new Error("no answer");
      return answer();
    });
    const result = await deviceModelCall({
      ...input,
      ...over,
      llm,
      fetch,
      onRateLimit: (ms) => waits.push(ms),
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    return { result, waits, slept, fetch, bodies };
  };

  it("is waited out for as long as the message says, and the turn keeps its answer", async () => {
    const { result, waits, slept, fetch } = await run([
      limited("Rate limit reached on tokens per minute (TPM). Please try again in 41.2s."),
      answered,
    ]);
    expect(result).toMatchObject({ status: "ok", attempts: 2 });
    expect(slept).toEqual([41_200 + RATE_LIMIT_WAIT.marginMs]);
    expect(waits).toEqual([slept[0], null]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("is waited out when nothing says how long", async () => {
    const { result, slept } = await run([limited("Slow down."), answered]);
    expect(result).toMatchObject({ status: "ok" });
    expect(slept).toEqual([RATE_LIMIT_WAIT.unknownMs + RATE_LIMIT_WAIT.marginMs]);
  });

  it("isn't waited for past the total: a daily limit fails at once", async () => {
    const { result, slept, waits } = await run([limited("Please try again in 1h12m3.5s.")]);
    expect(result).toMatchObject({ status: "error", error: "rate_limited", attempts: 1 });
    expect(slept).toEqual([]);
    expect(waits).toEqual([]);
  });

  it("stops within the report's six attempts and the total wait", async () => {
    const { result, slept } = await run([limited("Please try again in 30s.")]);
    expect(result).toMatchObject({ status: "error", error: "rate_limited" });
    expect(result.attempts).toBeLessThanOrEqual(6);
    expect(slept.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(RATE_LIMIT_WAIT.totalMs);
  });

  /** Groq's 400 for an answer that doesn't fit: the answer rides in the error. */
  const refused = () =>
    Response.json(
      {
        error: {
          message: "Failed to validate JSON.",
          code: "json_validate_failed",
          failed_generation: JSON.stringify({ proposals: [{ type: "task", target: null }] }),
        },
      },
      { status: 400 },
    );

  it("keeps the reason an answer was refused through the wait, so the turn isn't refused again", async () => {
    const { result, bodies } = await run([refused, limited("Please try again in 20s."), answered]);
    expect(result).toMatchObject({ status: "ok", attempts: 3 });
    expect(bodies[0]).not.toContain("was rejected");
    expect(bodies[1]).toContain("proposals.0.fields: ");
    expect(bodies[2]).toBe(bodies[1]);
  });

  it("uses every request a turn has before giving up on refusals and rate limits", async () => {
    const limit = limited("Please try again in 20s.");
    const turn = [refused, limit, refused, limit, refused];
    expect((await run([...turn, answered])).result).toMatchObject({ status: "ok", attempts: 6 });
    const { result, fetch } = await run([...turn, limit]);
    expect(result).toMatchObject({ status: "error", error: "rate_limited", attempts: 6 });
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  const room = (bodies: readonly string[]) =>
    bodies.map((body) => (JSON.parse(body) as { max_tokens: number }).max_tokens);
  const outOfRoom = "max completion tokens reached before generating a valid document";
  const cutOff = (body: ReturnType<typeof groqText>["body"]) => () => {
    const [choice] = (body as { choices: object[] }).choices;
    return Response.json({
      ...(body as object),
      choices: [{ ...choice, finish_reason: "length" }],
    });
  };
  const refusal = (failed_generation: string) => () =>
    Response.json(
      { error: { message: "no JSON", code: "json_validate_failed", failed_generation } },
      { status: 400 },
    );

  it.each([
    [
      "Groq sends what it has",
      cutOff(groqText('{"proposals":[{"ty', { input: 9, output: 9 }).body),
    ],
    ["the reasoning took it all", cutOff(groqText("", { input: 9, output: 9 }).body)],
    ["Groq refuses it and says why", refusal(outOfRoom)],
  ])("asks for a cut-off answer again with more room, and all of it: %s", async (_, first) => {
    const { result, bodies } = await run([first, limited("Please try again in 20s."), answered]);
    expect(result).toMatchObject({ status: "ok", attempts: 3 });
    expect(room(bodies)).toEqual([1_024, 3_072, 3_072]);
    expect(bodies[1]).toContain("there is room for all of it now");
    expect(bodies[2]).toBe(bodies[1]);
  });

  it("gives more room to an answer Groq refused and nobody could read, and to no other", async () => {
    expect(room((await run([refusal('{"proposals":[{"ty'), answered])).bodies)).toEqual([
      1_024, 3_072,
    ]);
    expect(room((await run([refused, answered])).bodies)).toEqual([1_024, 1_024]);
  });

  it("asks with the tool from then on once Groq refuses the strict request", async () => {
    const { result, bodies } = await run([
      () => Response.json({ error: { message: "bad response_format" } }, { status: 400 }),
      limited("Please try again in 20s."),
      () => Response.json(groqToolCall({ proposals: [] }, { input: 40, output: 8 }).body),
    ]);
    expect(result).toMatchObject({ status: "ok", attempts: 3 });
    const tools = bodies.map((body) => "tools" in JSON.parse(body));
    expect(tools).toEqual([false, true, true]);
  });

  it("ends when the debrief is cancelled mid-wait, and clears the notice", async () => {
    const controller = new AbortController();
    const waits: (number | null)[] = [];
    const result = await deviceModelCall({
      ...input,
      llm,
      signal: controller.signal,
      fetch: async () => limited("Please try again in 40s.")(),
      onRateLimit: (ms) => {
        waits.push(ms);
        if (ms !== null) controller.abort();
      },
    });
    expect(result).toMatchObject({ status: "error", error: "cancelled" });
    expect(waits.at(-1)).toBeNull();
  });

  it("reads only a duration from the message", () => {
    expect(retryAfterFromMessage("Please try again in 1m26.4s. Need more?")).toBe(86_400);
    expect(retryAfterFromMessage("Please try again in 820ms.")).toBe(820);
    expect(retryAfterFromMessage("Please try again later.")).toBeUndefined();
    expect(retryAfterFromMessage(undefined)).toBeUndefined();
  });
});
