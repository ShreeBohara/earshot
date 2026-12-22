import { expect, type Page, test } from "@playwright/test";
import { seriousViolations } from "../support/axe";
import { signInAsNewUser } from "../support/sign-in";
import { proposalCards, sayWithSpace, transcript, waitUntilReady } from "./support";

// A new user's first debrief on their own keys: Settings → Keys says which two it needs, a Deepgram
// key and a Groq key go in, and a whole debrief runs on the app's real adapters. The providers are
// answered in the page, in their documented shapes; nothing here reaches them.
test.skip(
  Boolean(process.env.BASE_URL),
  "Signs in with the local dev server's printed magic link.",
);
test.setTimeout(180_000);

/** Synthetic credentials, in no provider's real shape. */
const KEYS = {
  deepgram: "e2e-deepgram-not-a-key-0123456789-wxyz",
  groq: "e2e-groq-not-a-key-0123456789-abcd",
} as const;
const LINE = "Lumen Harbor asked for an onboarding workshop in July.";
const QUOTE = "asked for an onboarding workshop in July";

interface Seen {
  /** Requests and sockets to anything but this machine, the two providers aside. */
  readonly unexpected: string[];
  /** Earshot's own requests and frames that carried a key. */
  readonly leaks: string[];
  readonly speechSockets: URL[];
  turns: number;
  recaps: number;
}

const local = (url: URL) => ["localhost", "127.0.0.1"].includes(url.hostname);

/** Deepgram and Groq as the page sees them. Groq limits the first turn, as a free plan can. */
async function answerProviders(page: Page): Promise<Seen> {
  const seen: Seen = { unexpected: [], leaks: [], speechSockets: [], turns: 0, recaps: 0 };
  const carriesKey = (text: string) => Object.values(KEYS).some((key) => text.includes(key));
  page.on("request", (request) => {
    if (!local(new URL(request.url()))) return;
    if (carriesKey(JSON.stringify([request.url(), request.headers(), request.postData()])))
      seen.leaks.push(request.url());
  });
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (local(url)) return route.continue();
    const headers = { "access-control-allow-origin": "*" };
    const at = `${request.method()} ${url.origin}${url.pathname}`;
    if (at === "POST https://api.deepgram.com/v1/listen") {
      expect(request.headers().authorization).toBe(`Token ${KEYS.deepgram}`);
      expect(request.postData()).toBeNull();
      return route.fulfill({ status: 400, headers, json: { err_code: "Bad Request" } });
    }
    if (at === "GET https://api.groq.com/openai/v1/models")
      return route.fulfill({ headers, json: { data: [] } });
    if (at === "POST https://api.groq.com/openai/v1/chat/completions") {
      expect(request.headers().authorization).toBe(`Bearer ${KEYS.groq}`);
      const body = request.postDataJSON();
      const tool: string = body.tool_choice.function.name;
      expect(JSON.stringify(body.messages)).toContain(LINE);
      if (tool === "submit_proposals" && ++seen.turns === 1) {
        return route.fulfill({
          status: 429,
          // Groq doesn't expose Retry-After to browsers, so the message is all the app can read.
          headers: { ...headers, "retry-after": "5" },
          json: {
            error: {
              message: "Rate limit reached on tokens per minute (TPM). Please try again in 5s.",
              type: "tokens",
              code: "rate_limit_exceeded",
            },
          },
        });
      }
      if (tool === "submit_recap") seen.recaps++;
      const answer =
        tool === "submit_recap"
          ? { sentences: [{ kind: "headline", text: LINE, quotes: [LINE] }], lens: null }
          : {
              proposals: [
                {
                  type: "note",
                  target: { quote: "Lumen Harbor", kind: "company", company: null },
                  fields: { body: { value: "Wants an onboarding workshop in July", quote: QUOTE } },
                },
              ],
            };
      return route.fulfill({
        headers,
        json: {
          id: "chatcmpl-e2e",
          object: "chat.completion",
          created: 1_797_000_000,
          model: "openai/gpt-oss-20b",
          choices: [
            {
              index: 0,
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                tool_calls: [
                  {
                    id: "fc_e2e",
                    type: "function",
                    function: { name: tool, arguments: JSON.stringify(answer) },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 600, completion_tokens: 80, total_tokens: 680 },
        },
      });
    }
    seen.unexpected.push(at);
    return route.abort();
  });
  await page.routeWebSocket(/.*/, (ws) => {
    const url = new URL(ws.url());
    if (local(url)) {
      const server = ws.connectToServer();
      ws.onMessage((frame) => {
        if (carriesKey(String(frame))) seen.leaks.push(ws.url());
        server.send(frame);
      });
      return;
    }
    if (`${url.origin}${url.pathname}` !== "wss://api.deepgram.com/v1/listen") {
      seen.unexpected.push(ws.url());
      void ws.close();
      return;
    }
    seen.speechSockets.push(url);
    let said = false;
    const words = LINE.split(" ").map((word, index) => ({
      word: word.toLowerCase().replace(/\W/g, ""),
      punctuated_word: word,
      start: index * 0.1,
      end: index * 0.1 + 0.09,
      confidence: 0.99,
    }));
    ws.onMessage((frame) => {
      const type = typeof frame === "string" ? JSON.parse(frame).type : "audio";
      if (type === "Finalize" && !said) {
        said = true;
        ws.send(
          JSON.stringify({
            type: "Results",
            is_final: true,
            speech_final: false,
            from_finalize: true,
            channel: { alternatives: [{ transcript: LINE, confidence: 0.99, words }] },
          }),
        );
      }
      if (type === "CloseStream") {
        ws.send(JSON.stringify({ type: "Metadata", duration: 1.8 }));
        void ws.close();
      }
    });
  });
  return seen;
}

test("a new user adds the two keys a debrief needs, and one runs on Deepgram and Groq through a rate limit", async ({
  page,
}) => {
  const seen = await answerProviders(page);
  await signInAsNewUser(page);

  // With no keys, the capture screen says what's needed and where to get it.
  await page.goto("/capture");
  await expect(page.getByText("Add your keys to start")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("link", { name: /Get a key from Deepgram/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Get a key from Groq/ })).toBeVisible();

  await page.goto("/settings/keys");
  const needs = page.getByRole("region", { name: "A debrief needs two keys" });
  await expect(needs.getByText("Not added yet")).toHaveCount(2);
  const provider = page.getByLabel("Provider", { exact: true });
  await expect(provider.getByRole("option")).toHaveText([/^Deepgram/, /^Groq/, /^Anthropic/]);
  for (const id of ["deepgram", "groq"] as const) {
    // The form starts on the first missing key, and moves to the next one after a save.
    await expect(provider).toHaveValue(id);
    await page.getByLabel("Key", { exact: true }).fill(KEYS[id]);
    await page.getByRole("button", { name: "Check and save" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: `ending in ${KEYS[id].slice(-4)}` }),
    ).toBeVisible();
  }
  await expect(needs.getByText("Added", { exact: true })).toHaveCount(2);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    expect(await seriousViolations(page)).toEqual([]);
  }

  await page.goto("/capture");
  await expect(page.getByLabel("Speech-to-text")).toHaveValue("deepgram-nova3:default");
  await page.getByRole("button", { name: "Start debrief" }).click();
  await waitUntilReady(page);
  await sayWithSpace(page);
  await expect(transcript(page)).toContainText(LINE);

  // Groq's limit: the words are in, the wait is on screen, and the suggestion still comes.
  const waiting = page.getByRole("alert").filter({ hasText: "Groq is limiting requests" });
  await expect(waiting).toContainText("Your words are saved");
  expect(await seriousViolations(page)).toEqual([]);
  await expect(proposalCards(page).first()).toContainText("onboarding workshop", {
    timeout: 30_000,
  });
  await expect(waiting).toBeHidden();

  await page.getByRole("button", { name: /End debrief/ }).click();
  const ended = page.getByRole("region", { name: "Debrief ended" });
  await expect(ended).toBeVisible({ timeout: 30_000 });
  await expect(ended).toContainText("Nothing has been written to your CRM.");

  expect(seen.turns).toBe(2);
  expect(seen.recaps).toBe(1);
  expect(seen.speechSockets).toHaveLength(1);
  expect(seen.speechSockets[0]?.searchParams.get("model")).toBe("nova-3");
  expect(seen.speechSockets[0]?.searchParams.get("redact_usage")).toBe("true");
  expect(seen.unexpected).toEqual([]);
  expect(seen.leaks).toEqual([]);
});
