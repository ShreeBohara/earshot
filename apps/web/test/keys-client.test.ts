import { afterEach, describe, expect, it, vi } from "vitest";
import { checkKey, removeFromVault } from "@/lib/keys/client";
import { cleanKeyLabel, MAX_KEY_LABEL_LENGTH } from "@/lib/keys/labels";
import { describeProblem } from "@/lib/keys/reasons";
import type { KeyProblem } from "@/lib/keys/types";

const KEY = "sk-proj-CLIENTcanaryQz7Xw2Lp9Rt4Mn8Bv6CxKs5Hg";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Stubs fetch with one answer and returns the spy. */
function answer(status: number, body: unknown) {
  const spy = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(typeof body === "string" ? body : JSON.stringify(body), { status }),
  );
  vi.stubGlobal("fetch", spy);
  return spy;
}

describe("direct device checks", () => {
  it("sends a key exclusively to its provider, refuses redirects and ignores provider bodies", async () => {
    const spy = answer(200, { echo: KEY });
    expect(await checkKey("anthropic", KEY)).toEqual({ ok: true, last4: KEY.slice(-4) });
    const call = spy.mock.calls[0];
    if (!call) throw Error("Missing provider request");
    const [url, init] = call;
    expect(url).toBe("https://api.anthropic.com/v1/models");
    expect(new Headers(init.headers).get("x-api-key")).toBe(KEY);
    expect(init).toMatchObject({
      redirect: "error",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    for (const [status, problem] of [
      [401, "rejected"],
      [429, "rate_limited"],
      [503, "upstream_error"],
    ] as const) {
      answer(status, { echo: KEY });
      expect(await checkKey("anthropic", KEY)).toEqual({ ok: false, problem });
    }
  });
  it("returns an unavailable result if the provider blocks browser requests", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Blocked by CORS")));
    expect(await checkKey("groq", KEY)).toEqual({ ok: false, problem: "unreachable" });
  });
  it("removes legacy vault metadata by slot", async () => {
    const spy = answer(200, { ok: true, deleted: true });
    expect(await removeFromVault("groq", "work")).toEqual({ ok: true, deleted: true });
    expect(spy.mock.calls[0]?.[1].body).toBe(JSON.stringify({ provider: "groq", label: "work" }));
  });
});
describe("copy for every problem", () => {
  // A record, so adding a code to KeyProblem without copy fails to compile.
  const EVERY: Record<KeyProblem, true> = {
    method_not_allowed: true,
    invalid_request: true,
    unknown_provider: true,
    missing_key: true,
    rejected: true,
    rate_limited: true,
    upstream_error: true,
    unreachable: true,
    unauthorized: true,
    forbidden: true,
    too_many_requests: true,
    reauth_required: true,
    vault_off: true,
    invalid_label: true,
    server_error: true,
    network: true,
    storage: true,
  };

  it("gives each a pill, a sentence, and a state", () => {
    for (const problem of Object.keys(EVERY) as KeyProblem[]) {
      const copy = describeProblem(problem, { provider: "OpenAI" });
      expect(copy.pill.length, problem).toBeGreaterThan(0);
      expect(copy.message, problem).toMatch(/^[A-Z].*\.$/);
      expect(["failed", "conflict"]).toContain(copy.state);
    }
  });

  it("names the provider, and says how long to wait", () => {
    expect(describeProblem("rejected", { provider: "Deepgram" }).message).toMatch(/^Deepgram /);
    expect(describeProblem("unreachable", { provider: "Groq" }).message).toContain("reach Groq");
    expect(describeProblem("unreachable").message).toContain("reach the provider");
    expect(describeProblem("too_many_requests", { retryAfterSeconds: 30 }).message).toContain(
      "a minute",
    );
    expect(describeProblem("too_many_requests", { retryAfterSeconds: 421 }).message).toContain(
      "8 minutes",
    );
  });
});

describe("key labels", () => {
  it("accepts 1 to 64 printable characters, trimmed", () => {
    expect(cleanKeyLabel("  work ")).toBe("work");
    expect(cleanKeyLabel("x".repeat(MAX_KEY_LABEL_LENGTH))).toBe("x".repeat(MAX_KEY_LABEL_LENGTH));
    expect(cleanKeyLabel("x".repeat(MAX_KEY_LABEL_LENGTH + 1))).toBeNull();
    expect(cleanKeyLabel("   ")).toBeNull();
    expect(cleanKeyLabel("two\nlines")).toBeNull();
  });

  it("refuses a label that holds the key, or anything shaped like one", () => {
    expect(cleanKeyLabel(KEY, KEY)).toBeNull();
    expect(cleanKeyLabel(`mine: ${KEY}`, KEY)).toBeNull();
    expect(
      cleanKeyLabel(
        "dgcafe5f3e9a7c1b4d8e2f6a0c3b5d7e9f1a2c4b6",
        "dgcafe5f3e9a7c1b4d8e2f6a0c3b5d7e9f1a2c4b6",
      ),
    ).toBeNull();
    expect(cleanKeyLabel("sk-ant-abcdefghijklmnopqrstuvwxyz")).toBeNull();
    expect(cleanKeyLabel("AIzaSyAbcdefghijklmnopqrstuvwxyz012345678")).toBeNull();
    expect(cleanKeyLabel("work", KEY)).toBe("work");
  });
});
