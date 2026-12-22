// The nightly provider check's own logic, offline: which requests it reads from the app, and how it
// judges an answer. The workflow runs it against the real providers.
import { describe, expect, it } from "vitest";
import {
  type BrowserRequest,
  browserRequests,
  ORIGIN,
  preflightProblem,
  speechSockets,
} from "../scripts/provider-access";

const at = (url: string) => `${new URL(url).origin}${new URL(url).pathname}`;

describe("the provider access check", () => {
  it("covers every address the browser calls, with the headers the app sends", async () => {
    const requests = await browserRequests();
    expect(requests.map(({ method, url }) => `${method} ${at(url)}`)).toEqual([
      "POST https://api.deepgram.com/v1/listen",
      "GET https://api.groq.com/openai/v1/models",
      "GET https://api.anthropic.com/v1/models",
      // The strict JSON request, then the forced tool call it falls back to (ADR-0066).
      "POST https://api.groq.com/openai/v1/chat/completions",
      "POST https://api.groq.com/openai/v1/chat/completions",
      "POST https://api.anthropic.com/v1/messages",
      "POST https://api.groq.com/openai/v1/audio/transcriptions",
    ]);
    for (const { url, headers } of requests) {
      expect(headers).toContain(url.includes("anthropic") ? "x-api-key" : "authorization");
      if (url.includes("anthropic"))
        expect(headers).toContain("anthropic-dangerous-direct-browser-access");
      expect(headers).toEqual([...headers].sort());
    }
    const [strict, tool] = requests.filter(({ url }) => url.endsWith("/chat/completions"));
    expect(tool).toEqual(strict);
    expect((await speechSockets()).map(({ url }) => at(url))).toEqual([
      "wss://api.deepgram.com/v1/listen",
      "wss://api.deepgram.com/v2/listen",
    ]);
  });

  it("judges a preflight as a browser does", () => {
    const request: BrowserRequest = {
      use: "test",
      url: "https://provider.test/",
      method: "POST",
      headers: ["authorization", "content-type"],
    };
    const answer = (headers: Record<string, string>, status = 200) =>
      preflightProblem(request, new Response(null, { status, headers }));
    const allow = "access-control-allow-headers";
    const origin = { "access-control-allow-origin": "*" };
    expect(answer({ ...origin, [allow]: "Authorization, Content-Type" })).toBeNull();
    expect(
      answer({ "access-control-allow-origin": ORIGIN, [allow]: "authorization,content-type" }),
    ).toBeNull();
    // `*` doesn't cover Authorization.
    expect(answer({ ...origin, [allow]: "*" })).toContain("authorization");
    expect(answer({ [allow]: "authorization,content-type" })).toContain("(none)");
    expect(answer(origin, 405)).toContain("405");
  });
});
