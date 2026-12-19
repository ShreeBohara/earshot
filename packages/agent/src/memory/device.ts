// The memory reader on the device (Phase 7 WP1; ADRs 0048 and 0057): the browser asks the user's
// chosen provider directly, on the key saved on this device, by `deviceModelCall`'s rules (one
// endpoint per provider, no redirects, no cookies, no referrer, Anthropic's direct-access header).
// The key is read once, for this question, and is never stored, logged, or returned. The answer
// stays on the device: it crosses no trust boundary, so nothing here reports to a server.
import { directProviderFetch } from "../direct";
import { LLM_MODELS } from "../extractor";
import { LLM_PRICES } from "../prices";
import { ZERO_USAGE } from "../usage";
import { type AnswerQuestionInput, answerQuestion, type MemoryAnswer } from "./run";

export interface DeviceQuestion extends Omit<AnswerQuestionInput, "apiKey" | "fetch"> {
  /** Reads the device's key for this question, just before the call. */
  readonly key: () => Promise<string | undefined>;
  /** The browser's `fetch`. Requests go only to the provider's endpoint. */
  readonly fetch: typeof globalThis.fetch;
}

/** Asks on the device. Never throws for a missing key or a provider failure. */
export async function answerOnDevice(input: DeviceQuestion): Promise<MemoryAnswer> {
  const { key, fetch, ...question } = input;
  let apiKey: string | undefined;
  try {
    apiKey = (await key())?.trim();
  } catch {
    apiKey = undefined;
  }
  if (!apiKey) {
    return {
      provider: input.provider,
      model: input.model ?? LLM_MODELS[input.provider],
      answer: null,
      trace: null,
      failure: { code: "key_rejected", detail: "no_key" },
      context: { eligible: 0, selected: 0, overflow: false },
      usage: ZERO_USAGE,
      costUsd: 0,
      priceTable: (input.prices ?? LLM_PRICES).date,
      attempts: 0,
      latencyMs: 0,
    };
  }
  const result = await answerQuestion({
    ...question,
    apiKey,
    fetch: directProviderFetch(input.provider, fetch),
  });
  // The prompt never holds the key, so no answer can; if one ever did, it isn't shown.
  if (JSON.stringify(result).includes(apiKey)) {
    return {
      ...result,
      answer: null,
      trace: null,
      failure: { code: "invalid_output", detail: "key_in_output" },
    };
  }
  return result;
}
