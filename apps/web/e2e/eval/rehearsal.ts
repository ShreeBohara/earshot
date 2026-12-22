// A live run with no keys and no spend (EARSHOT_EVAL_REHEARSAL=1 with EARSHOT_EVAL_MODE=live): the
// app, the production edge entry, the pacing, and the report are the real ones, and this file
// answers for the providers inside the browser. Every other request off this computer is refused,
// so a rehearsal can't reach a provider even with a real key saved.
//
// It answers as a perfect provider would: the script's own words, and the eval cassettes' own
// suggestions. So it checks the plumbing, never the models.
import { readFileSync } from "node:fs";
import path from "node:path";
import type { LlmProvider } from "@earshot/core";
import { type DebriefScript, turnTranscript } from "@earshot/evals";
import type { BrowserContext, Route } from "@playwright/test";

export const REHEARSAL = process.env.EARSHOT_EVAL_REHEARSAL === "1";

/** How long the stand-ins take, so a report shows whether latency is measured at all. */
export const REHEARSAL_STT_MS = 300;
export const REHEARSAL_LLM_MS = 500;

const CASSETTES = path.resolve(import.meta.dirname, "../../../../packages/evals/cassettes");
const BYTES_PER_SECOND = 32_000; // PCM16 mono at 16 kHz

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A key that looks right and isn't one, put together here so no key-shaped text is committed. */
export function rehearsalKey(provider: string): string {
  const body = "0123456789abcdef".repeat(4);
  if (provider === "groq") return `gsk_${body.slice(0, 52)}`;
  if (provider === "anthropic") return `sk-ant-api03-${body}`;
  return body.slice(0, 40);
}

/** Words spread evenly over `seconds` of audio from `start`, as Deepgram and Whisper time them. */
function timed(text: string, start: number, seconds: number) {
  const words = text.split(/\s+/);
  const step = seconds / words.length;
  return words.map((word, n) => ({ word, start: start + n * step, end: start + (n + 0.9) * step }));
}

/** A cassette's answer. Read from the file: the package's own module brings the Worker's types. */
function recorded(file: string, scriptId: string, call: number): unknown {
  const { cassettes } = JSON.parse(readFileSync(path.join(CASSETTES, file), "utf8"));
  return cassettes[scriptId]?.interactions[call]?.response.body;
}

function llmAnswer(provider: LlmProvider, script: DebriefScript, request: string): unknown {
  if (!request.includes("submit_proposals")) {
    return recorded(`recap/${provider}.json`, script.id, 0);
  }
  const turn = script.turns.findIndex((candidate) =>
    request.includes(JSON.stringify(turnTranscript(candidate)).slice(1, -1)),
  );
  return recorded(`${provider}.json`, script.id, turn);
}

/** Stands in for every provider on every page of `context`, which will play `script`. */
export async function rehearse(context: BrowserContext, script: DebriefScript): Promise<void> {
  const headers = { "access-control-allow-origin": "*" };
  const llm = (provider: LlmProvider) => async (route: Route) => {
    const body = llmAnswer(provider, script, route.request().postData() ?? "");
    await sleep(REHEARSAL_LLM_MS);
    await route.fulfill(body ? { headers, json: body } : { headers, status: 500, json: {} });
  };
  let witnessed = 0;
  /** How long each line's audio was. Both witnesses time its words over it, or they'd disagree. */
  const lineSeconds: number[] = [];
  // The last route added is asked first, so the refusal comes before the stand-ins here.
  await context.route(
    (url) => url.protocol.startsWith("http") && url.hostname !== "localhost",
    (route) => route.abort(),
  );
  // Settings checks a Deepgram key by asking it to transcribe nothing, which a good key gets a 400
  // for (packages/keys/src/providers.ts).
  await context.route("https://api.deepgram.com/**", (route) =>
    route.fulfill({ headers, status: 400, json: {} }),
  );
  await context.route("https://api.groq.com/openai/v1/models", (route) =>
    route.fulfill({ headers, json: {} }),
  );
  await context.route("https://api.anthropic.com/v1/models**", (route) =>
    route.fulfill({ headers, json: {} }),
  );
  await context.route("https://api.groq.com/openai/v1/chat/completions", llm("groq"));
  await context.route("https://api.anthropic.com/v1/messages", llm("anthropic"));
  await context.route("https://api.groq.com/openai/v1/audio/transcriptions", async (route) => {
    const n = witnessed++;
    const turn = script.turns[n];
    const text = turn ? turnTranscript(turn) : "";
    await sleep(REHEARSAL_STT_MS);
    await route.fulfill({ headers, json: { text, words: timed(text, 0, lineSeconds[n] ?? 3) } });
  });

  // Deepgram Nova-3: one line of the script per Finalize that follows some audio, and its first word
  // while the audio comes in. Without that interim word the engine takes the provider's turn for
  // closed, and ends a turn after 600 ms instead of 1.5 s.
  let heard = 0;
  await context.routeWebSocket(/^wss:\/\//, (socket) => {
    if (new URL(socket.url()).hostname !== "api.deepgram.com") {
      void socket.close({ code: 1008, reason: "not in a rehearsal" });
      return;
    }
    let bytes = 0;
    let finalized = 0;
    let begun = false;
    socket.onMessage(async (message) => {
      if (typeof message !== "string") {
        bytes += message.byteLength;
        const line = script.turns[heard];
        if (begun || !line || bytes - finalized < BYTES_PER_SECOND / 2) return;
        begun = true;
        const start = finalized / BYTES_PER_SECOND;
        const words = timed(turnTranscript(line).split(/\s+/)[0] ?? "", start, 0.5);
        const transcript = words[0]?.word ?? "";
        socket.send(
          JSON.stringify({
            type: "Results",
            is_final: false,
            channel: { alternatives: [{ transcript, words }] },
          }),
        );
        return;
      }
      const { type } = JSON.parse(message) as { type?: string };
      if (type === "Configure") socket.send(JSON.stringify({ type: "ConfigureSuccess" }));
      if (type === "Finalize") {
        const start = finalized / BYTES_PER_SECOND;
        const seconds = (bytes - finalized) / BYTES_PER_SECOND;
        finalized = bytes;
        begun = false;
        const line = seconds > 0 ? script.turns[heard] : undefined;
        if (line) lineSeconds[heard++] = seconds;
        const transcript = line ? turnTranscript(line) : "";
        const words = line
          ? timed(transcript, start, seconds).map((word) => ({
              ...word,
              punctuated_word: word.word,
              confidence: 0.99,
            }))
          : [];
        await sleep(REHEARSAL_STT_MS);
        socket.send(
          JSON.stringify({
            type: "Results",
            is_final: true,
            speech_final: true,
            from_finalize: true,
            channel: { alternatives: [{ transcript, confidence: 0.99, words }] },
          }),
        );
      }
      if (type === "CloseStream") {
        socket.send(JSON.stringify({ type: "Metadata", duration: bytes / BYTES_PER_SECOND }));
        await socket.close({ code: 1000 });
      }
    });
  });
}
