// What the quick check (./quick.ts) does differently for Claude. Checked 2026-12-22 against
// platform.claude.com/docs: Sonnet 5.6's migration guide, structured outputs, pricing, rate limits.
//
// - Haiku 5.5 gets the product's request, byte for byte.
// - Sonnet 5.6 can't: it refuses a forced tool call. `sonnetBody` changes that and no more than it
//   has to. This is for comparing only; the product doesn't offer Sonnet.
// - Anthropic's limits are far above what one request at a time can reach, but it also limits sudden
//   bursts, so requests start slowly (the smoke eval's pacer), and a 429 or a 529 is sat out here.
import type { LlmPriceRow } from "@earshot/agent";

export const SONNET = "claude-sonnet-5-6";

export const SONNET_PRICE: LlmPriceRow = {
  provider: "anthropic",
  model: SONNET,
  inputUsdPerMTok: 2,
  outputUsdPerMTok: 10,
  cacheReadUsdPerMTok: 0.1,
  cacheWriteUsdPerMTok: 2.5,
  checkedAt: "2026-12-22",
};

/**
 * Sonnet always thinks, and its thinking comes out of the same allowance, so it gets twice the
 * product's 4,096. Only what's used is billed.
 */
export const SONNET_OUTPUT_TOKENS = 8_192;

/** The product's request to Haiku, as Sonnet 5.6 takes it. */
export function sonnetBody(body: Record<string, unknown>, effort: string): Record<string, unknown> {
  return {
    ...body,
    model: SONNET,
    max_tokens: SONNET_OUTPUT_TOKENS,
    // `any` and `tool` are a 400. The prompt already says to call the tool once, and it's strict.
    tool_choice: { type: "auto", disable_parallel_tool_use: true },
    output_config: { effort },
  };
}

interface ClaudeBody {
  readonly type?: string;
  readonly stop_reason?: string | null;
  readonly content?: readonly { readonly type: string; readonly text?: string }[];
  readonly error?: {
    readonly type?: string;
    readonly message?: string;
    readonly details?: { readonly error_code?: string } | null;
  };
}

const bodyOf = async (response: Response) =>
  (await response
    .clone()
    .json()
    .catch(() => null)) as ClaudeBody | null;

/**
 * A tool call counts only when Claude stopped to make it. After `schema_enforcement_failed`, or when
 * it ran out of room, what's there is to be thrown away, and the product's retry asks again.
 */
export async function onlyFinishedCalls(response: Response): Promise<Response> {
  const body = await bodyOf(response);
  if (!response.ok || !body?.content || body.stop_reason === "tool_use") return response;
  const content = body.content.filter(({ type }) => type !== "tool_use");
  return Response.json({ ...body, content }, { status: response.status });
}

/** What Claude answered instead of a call, for the report; null when it made one. */
export function insteadOfCall(body: unknown): string | null {
  const { type, stop_reason, content = [] } = (body ?? {}) as ClaudeBody;
  if (type !== "message" || content.some((part) => part.type === "tool_use")) return null;
  const text = content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join(" ");
  return `${stop_reason ?? "no stop reason"}: ${text.trim() || "no text"}`;
}

/** An organization's id can be in an error message, and the report is public. */
const IDS = /\b(?:org[-_]\w+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\b/gi;

/** A `fetch` that keeps why Anthropic turned a request down: the run's stop says only `http_400`. */
export function keepClaudeErrors(
  fetch: typeof globalThis.fetch,
  errors: string[],
): typeof globalThis.fetch {
  return (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    const response = await fetch(input, init);
    if (!response.ok) {
      const { type, message, details } = (await bodyOf(response))?.error ?? {};
      const said = (message ?? "no message").replace(IDS, "(id)").replace(/\s+/g, " ");
      const code = details?.error_code ? ` (${details.error_code})` : "";
      errors.push(`${response.status} ${type ?? "error"}${code}: ${said.slice(0, 400)}`);
    }
    return response;
  }) as typeof globalThis.fetch;
}

/** Longer than this isn't a minute's limit, so the run should stop. */
const LONGEST_WAIT_S = 300;
const MOST_TRIES = 5;
/** The wait when Anthropic doesn't say, doubled each time. */
const FIRST_WAIT_S = 5;

/**
 * A `fetch` that waits out Anthropic's 429 (too many requests, or too sudden) and 529 (overloaded),
 * as long as it asks, and sends the request again, unseen by the extractor. A 429 for the spend
 * limit goes straight through: waiting can't help.
 */
export function sitOutClaudeLimits(
  fetch: typeof globalThis.fetch,
  sleep: (ms: number, signal: AbortSignal) => Promise<void>,
): typeof globalThis.fetch {
  return (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    const signal = init?.signal ?? new AbortController().signal;
    for (let tries = 1; ; tries++) {
      const response = await fetch(input, init);
      if ((response.status !== 429 && response.status !== 529) || tries >= MOST_TRIES) {
        return response;
      }
      const error = (await bodyOf(response))?.error;
      if (error?.details?.error_code === "enforced_spend_limit_reached") return response;
      const asked = Number(response.headers.get("retry-after") ?? Number.NaN);
      const wait = Number.isFinite(asked) ? asked : FIRST_WAIT_S * 2 ** (tries - 1);
      if (wait > LONGEST_WAIT_S) return response;
      await response.body?.cancel();
      await sleep(Math.ceil(wait * 1_000), signal);
    }
  }) as typeof globalThis.fetch;
}
