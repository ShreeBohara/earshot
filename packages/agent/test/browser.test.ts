import { deviceInputHash } from "@earshot/core";
import { describe, expect, it, vi } from "vitest";
import { deviceModelCall } from "../src/browser";
import { LLM_MODELS } from "../src/extractor";
import {
  anthropicToolUse,
  DEMO_CALL_TIME,
  DEMO_TIME_ZONE,
  DEMO_UTTERANCES,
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
      const body = (provider === "anthropic" ? anthropicToolUse : groqToolCall)(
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
