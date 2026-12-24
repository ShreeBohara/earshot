import { describe, expect, it } from "vitest";
import type { TempCredential } from "../src/stt/adapter";
import { providerSocketUrl } from "../src/stt/credential";
import { createDeepgramFluxAdapter } from "../src/stt/deepgram-flux";
import { createDeepgramNova3Adapter } from "../src/stt/deepgram-nova3";
import { FakeSocketServer } from "../src/testing/fake-socket";

// The device chooses the fixed provider origin before opening a speech socket.
const deepgram: TempCredential = {
  provider: "deepgram",
  credential: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJjcmVkIn0.c2lnLWNyZWQ",
  expiresAt: "2026-11-15T12:00:30.000Z",
  url: "wss://api.deepgram.com",
};

describe("providerSocketUrl", () => {
  it("appends the provider's path to a bare origin", () => {
    expect(providerSocketUrl(deepgram, "deepgram", "/v1/listen").toString()).toBe(
      "wss://api.deepgram.com/v1/listen",
    );
  });

  it.each([
    "ws://localhost",
    // On the list too, as the address a key is checked at, but not a socket.
    "https://api.deepgram.com",
    "wss://earshot.example",
    "wss://api.deepgram.com.evil.example",
    "wss://user@api.deepgram.com",
    "wss://api.deepgram.com/?route=other",
  ])("rejects another credential endpoint %s", (url) => {
    expect(() => providerSocketUrl({ ...deepgram, url }, "deepgram", "/v2/listen")).toThrow();
  });
  it.each(["@other.example", "/v1/listen?key=wrong", "/../other"])(
    "refuses an unexpected socket path %s",
    (path) => {
      expect(() => providerSocketUrl(deepgram, "deepgram", path)).toThrow();
    },
  );
  it("refuses a credential minted for another provider", () => {
    expect(() => providerSocketUrl(deepgram, "assemblyai", "/v3/ws")).toThrow(
      expect.objectContaining({ code: "bad_request", retryable: false }),
    );
  });

  it("refuses a url that isn't one, without quoting the credential", () => {
    try {
      providerSocketUrl({ ...deepgram, url: "not a url" }, "deepgram", "/v1/listen");
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain(deepgram.credential);
      expect(error).toMatchObject({ code: "bad_request" });
    }
  });
});

describe("one Deepgram credential", () => {
  it("serves both Nova-3 (/v1/listen) and Flux (/v2/listen), as [token, api key]", async () => {
    const server = new FakeSocketServer();
    server.onConnection = (socket) => socket.accept("token");
    await createDeepgramNova3Adapter({ socket: server.factory }).connect({
      credential: deepgram,
      keyterms: [],
      baseOffsetMs: 0,
    });
    await createDeepgramFluxAdapter({ socket: server.factory }).connect({
      credential: deepgram,
      keyterms: [],
      baseOffsetMs: 0,
    });
    expect(server.sockets.map((socket) => socket.url.pathname)).toEqual([
      "/v1/listen",
      "/v2/listen",
    ]);
    for (const socket of server.sockets)
      expect(socket.protocols).toEqual(["token", deepgram.credential]);
  });
});
