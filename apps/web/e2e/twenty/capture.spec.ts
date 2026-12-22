import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { sayWithSpace, waitUntilReady } from "../capture/support";
import { hydrated } from "../inbox/support";
import { signInAsNewUser } from "../support/sign-in";

test("a mirrored Twenty company receives exactly the note and association approved in the browser", async ({
  page,
}) => {
  const origin = process.env.EARSHOT_TWENTY_TEST_ORIGIN,
    key = process.env.EARSHOT_TWENTY_TEST_KEY,
    proxy = process.env.EARSHOT_TWENTY_ORIGINS,
    recording = process.env.EARSHOT_TWENTY_RECORDING;
  if (!origin || !key || !proxy || !recording)
    throw new Error("The local Twenty fixture is required");
  if (new URL(origin).hostname !== "127.0.0.1" || new URL(proxy).hostname !== "127.0.0.1")
    throw new Error("Only a disposable loopback Twenty is supported");
  const name = `Lumen Harbor ${randomUUID().slice(0, 8)}`,
    line = `The team at ${name} requested a July onboarding workshop.`;
  const companyId = randomUUID();
  const raw = async (path: string, body?: object) => {
    const res = await fetch(new URL(path, origin), {
      redirect: "error",
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    expect(res.ok, `Twenty ${path.split("?")[0]} ${res.status}`).toBe(true);
    return (
      (await res.json()) as {
        data: { notes: Record<string, unknown>[]; noteTargets: Record<string, unknown>[] };
      }
    ).data;
  };
  await raw("/rest/companies", { id: companyId, name });
  const writes = async () =>
    (await readFile(recording, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((s) => JSON.parse(s));
  const unexpected: string[] = [];
  let captures = 0,
    extractions = 0;
  await page.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (["127.0.0.1", "localhost"].includes(url.hostname)) return route.continue();
    const json = (data: unknown) =>
      route.fulfill({ json: data, headers: { "access-control-allow-origin": "*" } });
    // Settings' check sends no audio: an accepted key gets a complaint about that.
    if (url.hostname === "api.deepgram.com")
      return route.fulfill({
        status: 400,
        json: { err_code: "Bad Request" },
        headers: { "access-control-allow-origin": "*" },
      });
    if (url.hostname === "api.anthropic.com" && url.pathname.endsWith("/models"))
      return json({ data: [] });
    if (url.hostname === "api.anthropic.com" && url.pathname.endsWith("/messages")) {
      const body = request.postDataJSON(),
        tool = body.tool_choice.name;
      expect(JSON.stringify(body.messages)).toContain(line);
      const input =
        tool === "submit_recap"
          ? { sentences: [{ kind: "headline", text: line, quotes: [line] }], lens: null }
          : {
              proposals: [
                {
                  type: "note",
                  target: { quote: name, kind: "company", company: null },
                  fields: { body: { value: line, quote: line } },
                },
              ],
            };
      if (tool === "submit_proposals") extractions++;
      return json({
        id: "msg_fixture_g1",
        type: "message",
        role: "assistant",
        model: "claude-haiku-5-5",
        content: [{ type: "tool_use", id: "toolu_fixture_g1", name: tool, input }],
        stop_reason: "tool_use",
        stop_sequence: null,
        usage: {
          input_tokens: 230,
          output_tokens: 70,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      });
    }
    unexpected.push(url.origin);
    return route.abort();
  });
  await page.routeWebSocket(/.*/, (ws) => {
    const url = new URL(ws.url());
    if (["localhost", "127.0.0.1"].includes(url.hostname)) {
      ws.connectToServer();
      return;
    }
    if (url.hostname !== "api.deepgram.com") {
      unexpected.push(url.origin);
      ws.close();
      return;
    }
    ws.onMessage((data) => {
      if (typeof data !== "string" || !data.includes("Finalize") || captures) return;
      captures++;
      ws.send(
        JSON.stringify({
          type: "Results",
          is_final: true,
          speech_final: false,
          from_finalize: true,
          channel: {
            alternatives: [
              {
                transcript: line,
                confidence: 0.99,
                words: line.split(" ").map((word, i) => ({
                  word: word.toLowerCase(),
                  punctuated_word: word,
                  start: i * 0.1,
                  end: i * 0.1 + 0.09,
                  confidence: 0.99,
                })),
              },
            ],
          },
        }),
      );
    });
  });
  await signInAsNewUser(page);
  await page.goto("/settings/crm");
  await page.getByLabel("Workspace URL").fill(proxy);
  await page.getByLabel("API key").fill(key);
  await page.getByRole("button", { name: "Verify and connect" }).click();
  await expect(page.getByText("Verified and connected.")).toBeVisible({ timeout: 45_000 });
  await page.goto("/settings/keys");
  for (const [provider, token] of [
    ["anthropic", "sk-ant-api03-synthetic00-browser-gate-abcdef123456"],
    ["deepgram", "aabbccddeeff00112233445566778899"],
  ] as const) {
    await page.getByLabel("Provider", { exact: true }).selectOption(provider);
    await page.getByLabel("Label", { exact: true }).fill("G1");
    await page.getByLabel("Key", { exact: true }).fill(token);
    await page.getByRole("button", { name: "Check and save" }).click();
    await expect(page.getByRole("list", { name: "Keys on this device" })).toContainText(
      token.slice(-4),
    );
  }
  await page.goto("/capture");
  const created = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/sessions" && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Start debrief" }).click();
  const session = await (await created).json();
  expect(session.entities).toEqual(
    expect.arrayContaining([expect.objectContaining({ name, kind: "company" })]),
  );
  await waitUntilReady(page);
  await sayWithSpace(page);
  await expect(page.getByRole("log", { name: "Transcript" })).toContainText(line);
  await expect(page.locator("[data-proposal-id]").first()).toBeVisible({ timeout: 20_000 });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: "Debrief ended" })).toBeVisible();
  expect(captures).toBe(1);
  expect(extractions).toBe(1);
  await expect
    .poll(
      async () => {
        await page.goto("/inbox");
        await hydrated(page);
        return page.getByRole("button", { name: "Preview the write" }).count();
      },
      { timeout: 125_000, intervals: [2000, 5000] },
    )
    .toBe(1);
  const proposalId = await page
    .getByRole("button", { name: "Preview the write" })
    .locator("xpath=ancestor::*[@data-proposal-id][1]")
    .getAttribute("data-proposal-id");
  expect(proposalId).toBeTruthy();
  const card = page.locator(`[data-proposal-id="${proposalId}"]`);
  const previewReq = page.waitForResponse((r) => r.url().endsWith("/sync/preview"));
  await card.getByRole("button", { name: "Preview the write" }).click();
  const response = await previewReq;
  expect(response.status()).toBe(200);
  const preview = await response.json();
  expect(preview.provider).toBe("twenty");
  const planned = preview.requests.map((r: { method: string; url: string; body: object }) => ({
    method: r.method,
    path: new URL(r.url).pathname,
    body: r.body,
  }));
  expect(planned.map((r: { path: string }) => r.path)).toEqual([
    "/rest/notes",
    "/rest/noteTargets",
  ]);
  expect(planned[1].body.targetCompanyId).toBe(companyId);
  expect(await writes()).toEqual([]);
  const decision = page.waitForResponse(
    (r) => r.url().endsWith("/reviews") && r.request().method() === "POST",
  );
  await card.getByRole("button", { name: "Accept", exact: true }).click();
  const accepted = await decision;
  expect(accepted.ok()).toBe(true);
  const payload = accepted.request().postDataJSON();
  expect(payload.preview.hash).toBe(preview.hash);
  await expect.poll(writes, { timeout: 60_000 }).toHaveLength(2);
  expect(await writes()).toEqual(planned);
  const noteId = planned[0].body.id;
  const notes = () => raw(`/rest/notes?filter=${encodeURIComponent(`id[eq]:${noteId}`)}`);
  const targets = () =>
    raw(`/rest/noteTargets?filter=${encodeURIComponent(`noteId[eq]:${noteId}`)}`);
  expect((await notes()).notes).toEqual([expect.objectContaining({ id: noteId })]);
  expect(JSON.stringify((await notes()).notes[0])).toContain(line);
  expect((await targets()).noteTargets).toEqual([
    expect.objectContaining({ noteId, targetCompanyId: companyId }),
  ]);
  await page.reload();
  await hydrated(page);
  const replay = await page.request.post(accepted.url(), {
    data: payload,
    headers: { origin: new URL(accepted.url()).origin },
  });
  expect([200, 409]).toContain(replay.status());
  await page.reload();
  await hydrated(page);
  await expect(page.getByText("Synced", { exact: true }).first()).toBeVisible();
  expect(await writes()).toEqual(planned);
  expect((await notes()).notes).toHaveLength(1);
  expect((await targets()).noteTargets).toHaveLength(1);
  expect(unexpected).toEqual([]);
  console.log(
    "Twenty browser G1: 1 captured turn, 1 preview, 1 approved note, 1 matching company association, 2 HTTP writes after retry/reload",
  );
});
