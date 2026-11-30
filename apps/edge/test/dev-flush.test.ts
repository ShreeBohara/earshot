import { uuidv7 } from "@earshot/core";
import { signDevReceipt, verifyDevFlush } from "@earshot/core/dev-flush";
import { expect, it } from "vitest";
import { developmentFlushStore } from "../src/dev-flush";

const env = {
  DEPLOY_ENV: "development",
  WEB_ORIGIN: "http://127.0.0.1:3100",
  EARSHOT_DEV_FLUSH_SECRET: "3a".repeat(32),
};
const tenant = { workspaceId: uuidv7(), userId: "test" };
const sessionId = uuidv7();
it("enables only an explicitly keyed, strict loopback development origin", () => {
  for (const config of [
    { ...env, DEPLOY_ENV: "production" },
    { ...env, WEB_ORIGIN: "https://public.example" },
    { ...env, WEB_ORIGIN: "http://localhost:3100/path" },
    { ...env, EARSHOT_DEV_FLUSH_SECRET: undefined },
  ]) {
    expect(developmentFlushStore(config)).toBeNull();
  }
});
it("does not follow redirects or acknowledge an unsigned or altered store receipt", async () => {
  for (const kind of ["redirect", "unsigned", "altered", "signed"]) {
    const store = developmentFlushStore(env, async (input, init) => {
      expect(init?.redirect).toBe("manual");
      const request = new Request(input, init),
        time = request.headers.get("x-earshot-flush-time") ?? "",
        signature = request.headers.get("x-earshot-flush-signature") ?? "";
      expect(
        await verifyDevFlush(
          await request.text(),
          env.EARSHOT_DEV_FLUSH_SECRET,
          time,
          signature,
          Date.now(),
        ),
      ).toBe(true);
      if (kind === "redirect")
        return new Response(null, { status: 302, headers: { location: "https://other.example" } });
      const receipt = await signDevReceipt(signature, 200, "[]", env.EARSHOT_DEV_FLUSH_SECRET);
      return new Response(kind === "altered" ? '["malformed"]' : "[]", {
        status: 200,
        headers: kind === "unsigned" ? {} : { "x-earshot-flush-receipt": receipt },
      });
    });
    if (!store) throw new Error("Missing fixture store");
    const result = store.storedIds(tenant, sessionId, 0, 1);
    if (kind === "signed") await expect(result).resolves.toEqual([]);
    else await expect(result).rejects.toThrow();
  }
});
