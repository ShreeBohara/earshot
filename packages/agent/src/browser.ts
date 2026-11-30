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
import { createRecapper } from "./recap/run";
import { ZERO_USAGE } from "./usage";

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
  try {
    if (input.signal.aborted)
      return {
        ...empty,
        status: "error",
        error: input.signal.reason?.name === "TimeoutError" ? "timeout" : "cancelled",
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
    const common = { utterances, apiKey, signal: input.signal };
    const call =
      input.turnId === null
        ? await createRecapper(options).write({
            ...common,
            proposals: input.proposals,
            lens: input.lens,
          })
        : await createProposalExtractor(options).extract({
            ...common,
            callTime: input.callTime,
            timeZone: input.timeZone,
            openAccount: input.openAccount,
          });
    const { attempts, latencyMs, usage } = call;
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
    if (error instanceof ExtractionError)
      return {
        inputHash,
        status: "error",
        error: input.signal.reason?.name === "TimeoutError" ? "timeout" : error.code,
        usage: error.usage,
        latencyMs: error.latencyMs,
        attempts: error.attempts,
      };
    return {
      ...empty,
      status: "error",
      error:
        input.signal.reason?.name === "TimeoutError"
          ? "timeout"
          : input.signal.aborted
            ? "cancelled"
            : "provider_error",
    };
  }
}
