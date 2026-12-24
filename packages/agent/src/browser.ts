// The device calls the user's selected provider. The session receives only tool arguments and
// usage for the transcript it already owns. The server performs linking, validation and pricing.
// One thing is settled here first: a contact card that only repeats the CRM is dropped, because the
// session isn't told what the CRM holds on a contact and this device is, as fingerprints (ADR-0071).
import {
  DeviceProviderResult,
  deviceInputHash,
  type LlmProvider,
  type ModelRejection,
  type RecapLensId,
  type UtteranceFinalV2,
} from "@earshot/core";
import type { AskProgress } from "./ask";
import { withoutClosingNotes } from "./closing-notes";
import { directProviderFetch } from "./direct";
import { ExtractionError } from "./errors";
import { createProposalExtractor } from "./extractor";
import { type KnownContactsContext, withoutKnownContacts } from "./known-contacts";
import { type RecapProposal, recapProposals } from "./recap/prompt";
import { createRecapper, RECAP_RETRY_POLICY } from "./recap/run";
import {
  abortableSleep,
  DEFAULT_RETRY_POLICY,
  nextRetryDelay,
  rateLimitDelay,
  withRejections,
} from "./retry";
import type { ToolProposal } from "./schema";
import { addUsage, ZERO_USAGE } from "./usage";

export { recapProposals };
export type DeviceCall = {
  sessionId: string;
  llm: { provider: LlmProvider; model: string };
  utterances: readonly UtteranceFinalV2[];
  key: () => Promise<string | undefined>;
  /** Cancels the call. Its deadline, and how long it waits out a rate limit, are its own. */
  signal: AbortSignal;
  fetch: typeof fetch;
  /** Told how long a rate limit holds the call up, then null once it carries on or stops. */
  onRateLimit?: (waitMs: number | null) => void;
  /** The waits between requests; tests pass their own. */
  sleep?: typeof abortableSleep;
} & (
  | {
      turnId: string;
      callTime: string;
      timeZone: string;
      openAccount: string | null;
      /**
       * What the CRM holds on the session's contacts, and the session so far. With it, a contact
       * card that only repeats the CRM is left out of the answer (ADR-0071), and so is a note that
       * only ends the debrief (ADR-0076).
       */
      known?: Pick<KnownContactsContext, "held" | "session" | "earlier">;
    }
  | { turnId: null; lens: RecapLensId | null; proposals: readonly RecapProposal[] }
);

/** The most LLM requests one result may report, over every run. */
const MAX_REQUESTS = 6;

/** The model's drafts, less the cards that would say nothing new. All of them if that fails. */
async function cardsToSend(
  drafts: readonly ToolProposal[],
  input: DeviceCall,
): Promise<readonly ToolProposal[]> {
  if (input.turnId === null || !input.known) return drafts;
  const { utterances, callTime, timeZone, known } = input;
  try {
    const said = withoutClosingNotes(drafts, { utterances, session: known.session });
    return await withoutKnownContacts(said, { ...known, utterances, callTime, timeZone });
  } catch {
    return drafts;
  }
}

export async function deviceModelCall(input: DeviceCall): Promise<DeviceProviderResult> {
  const utterances =
    input.turnId === null ? input.utterances.filter((u) => u.text.trim() !== "") : input.utterances;
  const inputHash = await deviceInputHash({ ...input, utterances });
  const empty = { inputHash, usage: ZERO_USAGE, attempts: 0, latencyMs: 0 };
  const policy = input.turnId === null ? RECAP_RETRY_POLICY : DEFAULT_RETRY_POLICY;
  const sleep = input.sleep ?? abortableSleep;
  // The deadline bounds the time spent asking. A rate limit's wait starts it afresh.
  let started = performance.now();
  let signal = AbortSignal.any([input.signal, AbortSignal.timeout(policy.deadlineMs)]);
  let waitedMs = 0;
  let usage = ZERO_USAGE;
  let attempts = 0;
  let latencyMs = 0;
  let rejections: readonly ModelRejection[] = [];
  // Carried from run to run. A run that started afresh after a rate limit would forget why its last
  // answer was refused, ask the same way, and could be refused again. On Groq's free plan a refused
  // answer and the retry right after it pass the minute's tokens, so that loop can spend every
  // request a turn has (ADR-0066).
  const progress: AskProgress = { requestsLeft: MAX_REQUESTS };
  const spent = () => (progress.requestsLeft ?? 0) <= 0;
  const rejected = () => (rejections.length > 0 ? { rejections: [...rejections] } : {});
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
    const direct = directProviderFetch(input.llm.provider, input.fetch);
    const options = { ...input.llm, fetch: direct };
    const common = { utterances, apiKey, progress };
    const invoke =
      input.turnId === null
        ? () =>
            createRecapper(options).write({
              ...common,
              signal,
              proposals: input.proposals,
              lens: input.lens,
            })
        : () =>
            createProposalExtractor(options).extract({
              ...common,
              signal,
              callTime: input.callTime,
              timeZone: input.timeZone,
              openAccount: input.openAccount,
            });
    let call: Awaited<ReturnType<typeof invoke>>;
    let attempt = 1;
    for (;;) {
      signal.throwIfAborted();
      try {
        call = await invoke();
        usage = addUsage(usage, call.usage);
        if ("drafts" in call) rejections = withRejections(rejections, call.rejections, attempts);
        attempts += call.attempts;
        latencyMs += call.latencyMs;
        break;
      } catch (error) {
        if (!(error instanceof ExtractionError)) throw error;
        usage = addUsage(usage, error.usage);
        if (input.turnId !== null)
          rejections = withRejections(rejections, error.rejections, attempts);
        attempts += error.attempts;
        latencyMs += error.latencyMs;
        if (error.code === "rate_limited") {
          const wait = rateLimitDelay(error.retryAfterMs, waitedMs);
          if (wait === null || spent()) throw error;
          waitedMs += wait;
          input.onRateLimit?.(wait);
          try {
            await sleep(wait, input.signal);
          } finally {
            input.onRateLimit?.(null);
          }
          started = performance.now();
          signal = AbortSignal.any([input.signal, AbortSignal.timeout(policy.deadlineMs)]);
          continue;
        }
        const delay = nextRetryDelay(policy, {
          attempt,
          failure: error,
          elapsedMs: performance.now() - started,
          random: Math.random(),
        });
        if (delay === null || spent()) throw error;
        attempt += 1;
        await sleep(delay, signal);
      }
    }
    const draftJson = JSON.stringify(
      "drafts" in call ? { proposals: await cardsToSend(call.drafts, input) } : call.output,
    );
    const report = { inputHash, attempts, latencyMs, usage, ...rejected() };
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
    // The caller's own cancel says why first: during a wait, the last deadline may have passed too.
    const ended = input.signal.aborted ? input.signal : signal;
    const report = DeviceProviderResult.safeParse({
      inputHash,
      status: "error",
      attempts,
      usage,
      latencyMs,
      ...rejected(),
      error: ended.aborted
        ? ended.reason?.name === "TimeoutError"
          ? "timeout"
          : "cancelled"
        : error instanceof ExtractionError
          ? error.code
          : "provider_error",
    });
    return report.success ? report.data : { ...empty, status: "error", error: "invalid_output" };
  }
}
