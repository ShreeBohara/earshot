// The quick check's budget, kept request by request, so a run can't go over it at list price.
//
// `runSmoke`'s own meter adds up a turn once it's over. By then a turn can have had two answers, and
// one that timed out has no usage to show. So this sits right around the network, inside every retry
// and wait: before a request goes out, the most it could cost has to fit in what's left, or it isn't
// sent and the run stops. Afterwards it counts what the provider says it used. A request that never
// said keeps the whole of what was set aside.
import { addUsage, type TokenUsage, ZERO_USAGE } from "@earshot/agent";

/** What a run has cost at list price. */
export interface SpendTotals {
  readonly budgetUsd: number;
  /** HTTP requests sent. */
  readonly requests: number;
  /** By the usage the provider reported. */
  readonly usd: number;
  readonly usage: TokenUsage;
  /** Requests that may have been billed and never said for how much, and the most they can have cost. */
  readonly unreported: number;
  readonly unreportedUsd: number;
  /** The next request might not have fitted, so it wasn't sent. */
  readonly full: boolean;
}

export interface Spend {
  readonly totals: SpendTotals;
  /** The network, within the budget. */
  guard(fetch: typeof globalThis.fetch): typeof globalThis.fetch;
}

export interface SpendOptions {
  readonly budgetUsd: number;
  readonly costUsd: (usage: TokenUsage) => number;
  /** Called when the next request might not fit, before its `fetch` rejects: stop the run. */
  readonly onFull: () => void;
  /** Called before a request goes out, with the most it can cost. */
  readonly onRequest?: (totals: SpendTotals, mostUsd: number) => void;
}

/** What providers add to a prompt that isn't in the request, such as how to call a tool. Generous. */
const HIDDEN_TOKENS = 2_000;

/**
 * The most a request can cost: every byte of it a token, which is three or four times what it comes to,
 * all of it written to the cache if that's dearer, and every output token it allows.
 */
export function mostUsd(body: string, costUsd: SpendOptions["costUsd"]): number {
  const asked = JSON.parse(body) as { max_tokens?: unknown; max_completion_tokens?: unknown };
  const outputTokens = asked.max_completion_tokens ?? asked.max_tokens;
  if (typeof outputTokens !== "number") throw new TypeError("a request must limit its output");
  const inputTokens = new TextEncoder().encode(body).length + HIDDEN_TOKENS;
  const usage = { ...ZERO_USAGE, inputTokens, outputTokens };
  return Math.max(costUsd(usage), costUsd({ ...usage, cacheWriteTokens: inputTokens }));
}

interface AnswerBody {
  readonly usage?: {
    // Groq
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
    readonly prompt_tokens_details?: { readonly cached_tokens?: number } | null;
    // Anthropic, whose input tokens leave out the cached ones
    readonly input_tokens?: number;
    readonly output_tokens?: number;
    readonly cache_read_input_tokens?: number | null;
    readonly cache_creation_input_tokens?: number | null;
  };
  readonly error?: { readonly code?: string; readonly failed_generation?: unknown };
}

/** What an answer says it used; null when it doesn't. */
function reported({ usage }: AnswerBody): TokenUsage | null {
  if (typeof usage?.prompt_tokens === "number") {
    return {
      ...ZERO_USAGE,
      inputTokens: usage.prompt_tokens,
      cachedInputTokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
      outputTokens: usage.completion_tokens ?? 0,
    };
  }
  if (typeof usage?.input_tokens !== "number" || typeof usage.output_tokens !== "number") {
    return null;
  }
  const cachedInputTokens = usage.cache_read_input_tokens ?? 0;
  const cacheWriteTokens = usage.cache_creation_input_tokens ?? 0;
  return {
    ...ZERO_USAGE,
    inputTokens: usage.input_tokens + cachedInputTokens + cacheWriteTokens,
    cachedInputTokens,
    cacheWriteTokens,
    outputTokens: usage.output_tokens,
  };
}

/** Turned down before a model ran, so free. Groq's 400 for an answer it refused came after one did. */
function turnedDown(status: number, { error }: AnswerBody): boolean {
  if (error?.failed_generation !== undefined || error?.code === "json_validate_failed")
    return false;
  return (status >= 400 && status < 500) || status === 529;
}

export function createSpend({ budgetUsd, costUsd, onFull, onRequest }: SpendOptions): Spend {
  let totals: SpendTotals = {
    budgetUsd,
    requests: 0,
    usd: 0,
    usage: ZERO_USAGE,
    unreported: 0,
    unreportedUsd: 0,
    full: false,
  };
  return {
    get totals() {
      return totals;
    },
    guard: (fetch) =>
      (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
        if (typeof init?.body !== "string") throw new TypeError("expected a JSON request body");
        const most = mostUsd(init.body, costUsd);
        if (totals.full || totals.usd + totals.unreportedUsd + most > budgetUsd) {
          totals = { ...totals, full: true };
          onFull();
          throw new DOMException("the next request might not fit the budget", "AbortError");
        }
        onRequest?.(totals, most);
        // Set aside now, and given back only when the answer says what it used.
        totals = {
          ...totals,
          requests: totals.requests + 1,
          unreported: totals.unreported + 1,
          unreportedUsd: totals.unreportedUsd + most,
        };
        const response = await fetch(input, init);
        const body = ((await response
          .clone()
          .json()
          .catch(() => null)) ?? {}) as AnswerBody;
        const usage = reported(body) ?? (turnedDown(response.status, body) ? ZERO_USAGE : null);
        if (usage) {
          totals = {
            ...totals,
            usd: totals.usd + costUsd(usage),
            usage: addUsage(totals.usage, usage),
            unreported: totals.unreported - 1,
            unreportedUsd: totals.unreported === 1 ? 0 : totals.unreportedUsd - most,
          };
        }
        return response;
      }) as typeof globalThis.fetch,
  };
}

const usd = (amount: number) => `$${amount.toFixed(4)}`;

/** What a run cost, for the end of its log and its report: `$0.0123 at list price for 5 requests`. */
export function spendText({
  requests,
  usd: spent,
  unreported,
  unreportedUsd,
}: SpendTotals): string {
  const plural = (n: number) => `${n} request${n === 1 ? "" : "s"}`;
  const more =
    unreported === 0
      ? ""
      : `, and at most ${usd(unreportedUsd)} more for ${plural(unreported)} that never said`;
  return `${usd(spent)} at list price for ${plural(requests)}${more}`;
}
