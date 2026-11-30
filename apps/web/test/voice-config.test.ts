import {
  DEV_SESSION_TICKET_SECRET,
  MAX_TICKET_LIFETIME_SECONDS,
  ticketFromSubprotocols,
  ticketSubprotocol,
  verifyTicket,
} from "@earshot/core";
import { describe, expect, it, vi } from "vitest";
import { mintCredential } from "@/lib/capture/api";
import { requestLogger } from "@/lib/log";
import { readSessionConfig, SessionConfigError } from "@/lib/voice/config";
import { issueTicket, sessionSocketUrl } from "@/lib/voice/tickets";
import { memoryLogger } from "./support/harness";

const SECRET = "cfgVx9Qm2Lr7Hw4Zp8Nc6Bt1Kd5Jy3Fg0Ua7Se2Wq";
const EDGE = "https://earshot-edge.example.workers.dev";
const NOW = new Date("2026-11-15T19:15:00.000Z");

describe("readSessionConfig", () => {
  it("runs with no configuration in development, on the development-only secret and the local edge Worker", () => {
    expect(readSessionConfig({}, "development")).toEqual({
      ticketSecret: DEV_SESSION_TICKET_SECRET,
      edgeOrigin: "ws://localhost:8787",
    });
    expect(readSessionConfig({ EDGE_DEV_URL: "http://localhost:9000" }, "development")).toEqual({
      ticketSecret: DEV_SESSION_TICKET_SECRET,
      edgeOrigin: "ws://localhost:9000",
    });
    // EDGE_PUBLIC_URL wins over EDGE_DEV_URL wherever it's set.
    expect(
      readSessionConfig(
        { EDGE_PUBLIC_URL: EDGE, EDGE_DEV_URL: "http://localhost:9000" },
        "development",
      ).edgeOrigin,
    ).toBe("wss://earshot-edge.example.workers.dev");
  });

  it("requires both values outside development", () => {
    expect(() => readSessionConfig({ EDGE_PUBLIC_URL: EDGE }, "production")).toThrow(
      /EARSHOT_SESSION_TICKET_SECRET is not set/,
    );
    expect(() =>
      readSessionConfig(
        { EARSHOT_SESSION_TICKET_SECRET: SECRET, EDGE_DEV_URL: EDGE },
        "production",
      ),
    ).toThrow(/EDGE_PUBLIC_URL is not set/);
    expect(
      readSessionConfig(
        { EARSHOT_SESSION_TICKET_SECRET: ` ${SECRET}\n`, EDGE_PUBLIC_URL: EDGE },
        "production",
      ),
    ).toEqual({ ticketSecret: SECRET, edgeOrigin: "wss://earshot-edge.example.workers.dev" });
  });

  it("refuses the development-only secret outside development, however it's padded", () => {
    for (const secret of [DEV_SESSION_TICKET_SECRET, `  ${DEV_SESSION_TICKET_SECRET}\n`]) {
      expect(() =>
        readSessionConfig(
          { EARSHOT_SESSION_TICKET_SECRET: secret, EDGE_PUBLIC_URL: EDGE },
          "production",
        ),
      ).toThrow(/development-only value/);
    }
  });

  it("refuses a secret shorter than 32 bytes, in any mode", () => {
    for (const mode of ["development", "production"] as const) {
      expect(() =>
        readSessionConfig(
          { EARSHOT_SESSION_TICKET_SECRET: "x".repeat(31), EDGE_PUBLIC_URL: EDGE },
          mode,
        ),
      ).toThrow(/at least 32 bytes/);
    }
    // Bytes, not characters: 11 three-byte characters are 33 bytes.
    expect(
      readSessionConfig(
        { EARSHOT_SESSION_TICKET_SECRET: "鍵".repeat(11), EDGE_PUBLIC_URL: EDGE },
        "production",
      ).ticketSecret,
    ).toBe("鍵".repeat(11));
  });

  it("turns the edge URL into a WebSocket origin, and refuses anything but an https origin outside localhost", () => {
    const origin = (url: string, mode: "development" | "production" = "production") =>
      readSessionConfig({ EARSHOT_SESSION_TICKET_SECRET: SECRET, EDGE_PUBLIC_URL: url }, mode)
        .edgeOrigin;
    expect(origin("https://edge.example")).toBe("wss://edge.example");
    expect(origin("https://edge.example/")).toBe("wss://edge.example");
    expect(origin("wss://edge.example:8443")).toBe("wss://edge.example:8443");
    expect(origin("http://localhost:8788")).toBe("ws://localhost:8788");
    expect(origin("http://127.0.0.1:8788")).toBe("ws://127.0.0.1:8788");
    expect(origin("http://edge.example", "development")).toBe("ws://edge.example");

    const refused: Array<[string, RegExp]> = [
      ["http://edge.example", /must use https outside development/],
      ["ws://edge.example", /must use https outside development/],
      ["ftp://edge.example", /must use https/],
      ["edge.example", /must be an absolute URL/],
      ["https://edge.example/v1", /must be an origin/],
      ["https://edge.example/?x=1", /must be an origin/],
      ["https://edge.example/#x", /must be an origin/],
      ["https://user:pass@edge.example", /must be an origin/],
    ];
    for (const [url, message] of refused) {
      expect(() => origin(url), url).toThrow(SessionConfigError);
      expect(() => origin(url), url).toThrow(message);
    }
  });

  it("never quotes a value in its errors", () => {
    const values = [
      { EARSHOT_SESSION_TICKET_SECRET: "tiny-secret-value", EDGE_PUBLIC_URL: EDGE },
      {
        EARSHOT_SESSION_TICKET_SECRET: SECRET,
        EDGE_PUBLIC_URL: "https://secret-host.example/path",
      },
    ];
    for (const env of values) {
      try {
        readSessionConfig(env, "production");
        throw new Error("expected a SessionConfigError");
      } catch (error) {
        expect(error).toBeInstanceOf(SessionConfigError);
        const { message } = error as Error;
        expect(message).not.toContain("tiny-secret-value");
        expect(message).not.toContain("secret-host");
      }
    }
  });
});

describe("issueTicket", () => {
  const input = {
    sessionId: "6f1d2c3b-4a5e-4f60-8a7b-000000000042",
    userId: "IiHAYqZeoqRVJKnPKlhiKA1ExUTrVh2N",
    workspaceId: "6f1d2c3b-4a5e-4f60-8a7b-000000000007",
    now: NOW,
  };

  it("signs a 60-second ticket for this session, user, and workspace that core's verifyTicket accepts", async () => {
    const { ticket, expiresAt } = await issueTicket(SECRET, input);
    expect(expiresAt).toEqual(new Date(NOW.getTime() + MAX_TICKET_LIFETIME_SECONDS * 1000));
    const verified = await verifyTicket(SECRET, ticket, NOW);
    expect(verified).toMatchObject({
      ok: true,
      claims: { v: 1, sid: input.sessionId, uid: input.userId, wid: input.workspaceId },
    });
    // It rides in the subprotocol, and comes back out whole.
    expect(ticketFromSubprotocols(`earshot.v1, ${ticketSubprotocol(ticket)}`)).toBe(ticket);
  });

  it("gives every ticket its own jti", async () => {
    const a = await verifyTicket(SECRET, (await issueTicket(SECRET, input)).ticket, NOW);
    const b = await verifyTicket(SECRET, (await issueTicket(SECRET, input)).ticket, NOW);
    if (!a.ok || !b.ok) throw new Error("both tickets should verify");
    expect(a.claims.jti).not.toBe(b.claims.jti);
  });

  it("puts the session in the socket's URL, and the ticket nowhere in it", async () => {
    expect(sessionSocketUrl("wss://edge.example", input.sessionId)).toBe(
      `wss://edge.example/v1/sessions/${input.sessionId}/ws`,
    );
  });
});

describe("direct speech credentials", () => {
  const key = "synthetic-device-only-speech";
  const signal = new AbortController().signal;
  it("mints only at AssemblyAI and ignores provider-controlled destinations", async () => {
    const fetch = vi.fn(async () =>
      Response.json({ token: "temporary", url: "wss://unexpected.example" }),
    );
    expect(await mintCredential(fetch, { provider: "assemblyai", key, signal })).toMatchObject({
      credential: "temporary",
      url: "wss://streaming.assemblyai.com",
    });
    expect(fetch).toHaveBeenCalledWith(
      "https://streaming.assemblyai.com/v3/token?expires_in_seconds=60",
      expect.objectContaining({
        headers: { authorization: key },
        redirect: "error",
        credentials: "omit",
      }),
    );
  });
  it("hands Deepgram's browser key to the fixed socket without an HTTP mint", async () => {
    const fetch = vi.fn();
    expect(await mintCredential(fetch, { provider: "deepgram", key, signal })).toMatchObject({
      credential: key,
      url: "wss://api.deepgram.com",
    });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("rejects an upstream that echoes the device key as the streaming token", async () => {
    await expect(
      mintCredential(async () => Response.json({ token: key }), {
        provider: "assemblyai",
        key,
        signal,
      }),
    ).rejects.toMatchObject({ code: "credential_failed" });
  });
});
describe("requestLogger", () => {
  it("redacts this request's own secrets from messages and details, on top of the app's", () => {
    const base = memoryLogger(["app-wide-secret-value"]);
    const log = requestLogger(base);
    const key = "0123456789abcdef0123456789abcdef"; // no known shape, like an AssemblyAI key
    const ticket = "eyJ2IjoxLCJzaWQiOiIwMWExYzZlMiJ9.c2lnbmF0dXJlLWJ5dGVzLWhlcmUtdGhpcw";
    log.addSecret(key);
    log.addSecret(` ${ticket} `);
    log.addSecret("");
    log.addSecret(undefined);

    log.info(`key ${key}`, { ticket, nested: [{ key }], app: "app-wide-secret-value" });
    log.warn("ticket", { error: Object.assign(new Error(ticket), { code: "E_TICKET" }) });
    log.error("plain");

    expect(base.lines).toEqual([
      'info key [REDACTED] {"ticket":"[REDACTED]","nested":[{"key":"[REDACTED]"}],"app":"[REDACTED]"}',
      'warn ticket {"error":{"name":"Error","code":"E_TICKET"}}',
      "error plain",
    ]);
  });

  it("keeps each request's secrets to that request", () => {
    const base = memoryLogger();
    const first = requestLogger(base);
    const second = requestLogger(base);
    first.addSecret("first-request-secret");
    second.info("first-request-secret");
    expect(base.lines).toEqual(["info first-request-secret"]);
  });
});
