// The device calls the user's selected provider. The session receives only tool arguments and
// usage for the transcript it already owns. The server performs linking, validation and pricing.
import {
  DeviceProviderResult,
  deviceInputHash,
  type LlmProvider,
  type RecapLensId,
  type UtteranceFinalV2,
} from "@earshot/core";
import { ExtractionError } from "./errors";
import { createProposalExtractor } from "./extractor";
import { type RecapProposal, recapProposals } from "./recap/prompt";
import { createRecapper, RECAP_RETRY_POLICY } from "./recap/run";
import { abortableSleep, DEFAULT_RETRY_POLICY, nextRetryDelay } from "./retry";
import { addUsage, ZERO_USAGE } from "./usage";

export { recapProposals };
export type DeviceCall = {
  sessionId: string;
  llm: { provider: LlmProvider; model: string };
  utterances: readonly UtteranceFinalV2[];
  key: () => Promise<string | undefined>;
  signal: AbortSignal;
  fetch: typeof fetch;
} & (
  | { turnId: string; callTime: string; timeZone: string; openAccount: string | null }
  | { turnId: null; lens: RecapLensId | null; proposals: readonly RecapProposal[] }
);

export async function deviceModelCall(input: DeviceCall): Promise<DeviceProviderResult> {
  const utterances =
    input.turnId === null ? input.utterances.filter((u) => u.text.trim() !== "") : input.utterances;
  const inputHash = await deviceInputHash({ ...input, utterances });
  const empty = { inputHash, usage: ZERO_USAGE, attempts: 0, latencyMs: 0 };
  const policy = input.turnId === null ? RECAP_RETRY_POLICY : DEFAULT_RETRY_POLICY;
  const started = performance.now();
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(policy.deadlineMs)]);
  let usage = ZERO_USAGE;
  let attempts = 0;
  let latencyMs = 0;
  try {
    if (signal.aborted)
      return {
        ...empty,
        status: "error",
        error: signal.reason?.name === "TimeoutError" ? "timeout" : "cancelled",
      };
    if (!utterances.length) return { ...empty, status: "error", error: "invalid_output" };
    const apiKey = await input.key();
    if (!apiKey) return { ...empty, status: "error", error: "key_rejected" };
    const endpoint =
      input.llm.provider === "anthropic"
        ? "https://api.anthropic.com/v1/messages"
        : "https://api.groq.com/openai/v1/chat/completions";
    const direct: typeof fetch = (url, init) => {
      const request = new Request(url, init);
      if (request.url !== endpoint) throw new Error("Unexpected device model endpoint");
      if (input.llm.provider === "anthropic")
        request.headers.set("anthropic-dangerous-direct-browser-access", "true");
      return input.fetch(request, {
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        mode: "cors",
      });
    };
    const options = { ...input.llm, fetch: direct };
    const common = { utterances, apiKey, signal };
    const invoke =
      input.turnId === null
        ? () =>
            createRecapper(options).write({
              ...common,
              proposals: input.proposals,
              lens: input.lens,
            })
        : () =>
            createProposalExtractor(options).extract({
              ...common,
              callTime: input.callTime,
              timeZone: input.timeZone,
              openAccount: input.openAccount,
            });
    let call: Awaited<ReturnType<typeof invoke>>;
    for (let attempt = 1; ; attempt++) {
      signal.throwIfAborted();
      try {
        call = await invoke();
        usage = addUsage(usage, call.usage);
        attempts += call.attempts;
        latencyMs += call.latencyMs;
        break;
      } catch (error) {
        if (!(error instanceof ExtractionError)) throw error;
        usage = addUsage(usage, error.usage);
        attempts += error.attempts;
        latencyMs += error.latencyMs;
        const delay = nextRetryDelay(policy, {
          attempt,
          failure: error,
          elapsedMs: performance.now() - started,
          random: Math.random(),
        });
        if (delay === null) throw error;
        await abortableSleep(delay, signal);
      }
    }
    const draftJson = JSON.stringify("drafts" in call ? { proposals: call.drafts } : call.output);
    const report = { inputHash, attempts, latencyMs, usage };
    if (draftJson.includes(apiKey)) return { ...report, status: "error", error: "invalid_output" };
    const result = DeviceProviderResult.safeParse({ ...report, status: "ok", draftJson });
    if (result.success) return result.data;
    const invalid = DeviceProviderResult.safeParse({
      ...report,
      status: "error",
      error: "invalid_output",
    });
    return invalid.success ? invalid.data : { ...empty, status: "error", error: "invalid_output" };
  } catch (error) {
    const report = DeviceProviderResult.safeParse({
      inputHash,
      status: "error",
      attempts,
      usage,
      latencyMs,
      error: signal.aborted
        ? signal.reason?.name === "TimeoutError"
          ? "timeout"
          : "cancelled"
        : error instanceof ExtractionError
          ? error.code
          : "provider_error",
    });
    return report.success ? report.data : { ...empty, status: "error", error: "invalid_output" };
  }
}
