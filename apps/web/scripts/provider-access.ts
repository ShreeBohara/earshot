// Whether a browser may call every provider address the app calls. No key, no audio, no cost.
//
//   pnpm --filter @earshot/web check:providers
//
// The addresses, methods, and headers come from the app's own code, run against a `fetch` that
// records the request instead of sending it, so this can't fall behind the app. Each recorded
// request becomes the CORS preflight a browser would send first (`OPTIONS`, with the header names
// lowercase, sorted, and comma-separated), judged as a browser judges the answer. A WebSocket has no
// preflight, so each speech socket is asked for without a key: a 401 shows that the address still
// exists and still wants one.
import { pathToFileURL } from "node:url";
import { deviceModelCall } from "@earshot/agent/browser";
import {
  createDeepgramFluxAdapter,
  createDeepgramNova3Adapter,
  createGroqWitness,
} from "@earshot/voice";
import { LLM_OPTIONS, STT_OPTIONS } from "../lib/capture/providers";
import { checkKey } from "../lib/keys/client";
import { OFFERED_PROVIDERS } from "../lib/keys/needs";

/** Any origin the provider hasn't heard of: a public endpoint must allow them all. */
export const ORIGIN = "https://earshot.example";
const NOT_A_KEY = "not-a-key";
const TIMEOUT_MS = 15_000;

/** Header names a browser may send without asking first, when their values are plain. */
const SAFELISTED = new Set(["accept", "accept-language", "content-language"]);

export interface BrowserRequest {
  /** What the app uses it for. */
  readonly use: string;
  readonly url: string;
  readonly method: string;
  /** The headers a preflight asks for: lowercase and sorted. */
  readonly headers: readonly string[];
}

export interface SocketRequest {
  readonly use: string;
  readonly url: string;
}

/**
 * A `fetch` that records each request and answers 400, so nothing is retried as it was. Groq's model
 * is asked twice: a 400 with no answer in it reads as the strict request refused, so the app goes
 * on to the forced tool call (ADR-0066), and that request is checked too.
 */
function recorder(use: string, into: BrowserRequest[]): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    // `Request` adds a form's own content type, which needs no permission.
    const headers = [...request.headers.entries()]
      .filter(([name, value]) => !(name === "content-type" && value.startsWith("multipart/")))
      .map(([name]) => name)
      .filter((name) => !SAFELISTED.has(name))
      .sort();
    into.push({ use, url: request.url, method: request.method, headers });
    return new Response(null, { status: 400 });
  };
}

/** Every request the app's browser code makes to a provider: key checks, the model, the witness. */
export async function browserRequests(): Promise<BrowserRequest[]> {
  const requests: BrowserRequest[] = [];
  const real = globalThis.fetch;
  try {
    for (const { id } of OFFERED_PROVIDERS) {
      globalThis.fetch = recorder(`${id} key check`, requests);
      await checkKey(id, NOT_A_KEY);
    }
  } finally {
    globalThis.fetch = real;
  }
  for (const { id, model } of LLM_OPTIONS) {
    await deviceModelCall({
      sessionId: "access-check",
      turnId: "access-check",
      llm: { provider: id, model },
      utterances: [
        {
          utteranceId: "01a00000-0000-7000-8000-000000000001",
          text: "Hello.",
          confidence: 1,
          startMs: 0,
          endMs: 500,
          witness: "biased",
        },
      ],
      callTime: "2026-01-05T10:00:00.000Z",
      timeZone: "UTC",
      openAccount: null,
      key: async () => NOT_A_KEY,
      signal: new AbortController().signal,
      fetch: recorder(`${id} model`, requests),
    });
  }
  await createGroqWitness({
    key: () => NOT_A_KEY,
    fetch: recorder("groq second witness", requests),
  }).transcribe(new Int16Array(16_000), { turnStartMs: 0 });
  return requests;
}

/** The address of every speech socket the app offers. */
export async function speechSockets(): Promise<SocketRequest[]> {
  const sockets: SocketRequest[] = [];
  for (const { id } of STT_OPTIONS) {
    const create = id === "deepgram-flux" ? createDeepgramFluxAdapter : createDeepgramNova3Adapter;
    const socket = (url: string): never => {
      sockets.push({ use: `${id} stream`, url });
      throw new Error("recorded");
    };
    await create({ socket })
      .connect({
        credential: {
          provider: "deepgram",
          credential: NOT_A_KEY,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          url: "wss://api.deepgram.com",
        },
        keyterms: [],
        baseOffsetMs: 0,
      })
      .catch(() => {});
  }
  return sockets;
}

/** Why a browser would refuse to send `request` after this preflight answer, or null if it wouldn't. */
export function preflightProblem(request: BrowserRequest, response: Response): string | null {
  if (!response.ok) return `the preflight answered ${response.status}`;
  const list = (name: string) =>
    (response.headers.get(name) ?? "").split(",").map((item) => item.trim().toLowerCase());
  const origin = response.headers.get("access-control-allow-origin");
  if (origin !== "*" && origin !== ORIGIN) return `it allows the origin ${origin ?? "(none)"}`;
  const methods = list("access-control-allow-methods");
  const simple = request.method === "GET" || request.method === "POST";
  if (!simple && !methods.includes("*") && !methods.includes(request.method.toLowerCase()))
    return `it doesn't allow ${request.method}`;
  const allowed = list("access-control-allow-headers");
  // `*` never covers `authorization`: the Fetch standard has it named.
  const refused = request.headers.filter(
    (name) => !allowed.includes(name) && !(allowed.includes("*") && name !== "authorization"),
  );
  return refused.length > 0 ? `it doesn't allow the header ${refused.join(", ")}` : null;
}

async function checkRequest(request: BrowserRequest): Promise<string | null> {
  const response = await fetch(request.url, {
    method: "OPTIONS",
    headers: {
      origin: ORIGIN,
      "access-control-request-method": request.method,
      ...(request.headers.length > 0
        ? { "access-control-request-headers": request.headers.join(",") }
        : {}),
    },
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  await response.body?.cancel();
  return preflightProblem(request, response);
}

async function checkSocket({ url }: SocketRequest): Promise<string | null> {
  const response = await fetch(url.replace(/^wss:/, "https:"), {
    headers: { origin: ORIGIN },
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  await response.body?.cancel();
  return response.status === 401 ? null : `without a key it answered ${response.status}, not 401`;
}

/** Tries once more after a failure, so one dropped connection doesn't fail the night. */
async function twice(check: () => Promise<string | null>): Promise<string | null> {
  const attempt = () => check().catch((error: unknown) => `it couldn't be reached (${error})`);
  return (await attempt()) === null ? null : attempt();
}

async function main(): Promise<void> {
  const requests = await browserRequests();
  const sockets = await speechSockets();
  const results = await Promise.all([
    ...requests.map(async (request) => ({
      ...request,
      problem: await twice(() => checkRequest(request)),
    })),
    ...sockets.map(async (socket) => ({
      ...socket,
      method: "WebSocket",
      problem: await twice(() => checkSocket(socket)),
    })),
  ]);
  for (const { use, method, url, problem } of results) {
    const { origin, pathname } = new URL(url);
    console.log(
      `${problem ? "FAIL" : "ok  "} ${use}: ${method} ${origin}${pathname}${problem ? `: ${problem}` : ""}`,
    );
  }
  if (results.some(({ problem }) => problem)) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
