import { expect, test } from "@playwright/test";
import { openFakeCapture, proposalCards, sayWithSpace, waitUntilReady } from "./support";

test("an offline device model produces a reviewed draft and recap without a credential on any Earshot request or frame", async ({
  page,
}) => {
  const canary = "earshot.fake-stt.placeholder-turn-key";
  const leaks: string[] = [];
  const messages: {
    t: string;
    result?: { status: string };
    recap?: { result: { status: string } };
  }[] = [];
  const remote: string[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (
      !["localhost", "127.0.0.1"].includes(url.hostname) &&
      ["http:", "https:"].includes(url.protocol)
    )
      remote.push(url.origin);
    if (JSON.stringify([req.url(), req.headers(), req.postData()]).includes(canary))
      leaks.push("http");
  });
  page.on("websocket", (ws) => {
    ws.on("framesent", ({ payload }) => {
      const frame = String(payload);
      if (frame.includes(canary)) leaks.push("socket");
      try {
        const body = JSON.parse(frame);
        if (body.t === "turn_end" || body.t === "end") messages.push(body);
      } catch {}
    });
  });
  const start = await openFakeCapture(page);
  await start.click();
  await waitUntilReady(page);
  await sayWithSpace(page);
  await expect(proposalCards(page).first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: /End debrief/ }).click();
  await expect.poll(() => messages.map((m) => m.t)).toContain("end");
  expect(messages.find((m) => m.t === "turn_end")?.result?.status).toBe("ok");
  expect(messages.find((m) => m.t === "end")?.recap?.result.status).toBe("ok");
  expect(leaks).toEqual([]);
  expect(remote).toEqual([]);
});
