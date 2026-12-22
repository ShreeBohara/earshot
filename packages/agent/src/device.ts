import {
  containsKeyShape,
  type DeviceProviderResult,
  type LlmProvider,
  type RecapRequest,
  type UsageRecordedV1,
  type UtteranceFinalV2,
  uuidv7,
} from "@earshot/core";
import { findLlmPrice, LLM_PRICES, llmCostUsd } from "./prices";
import { checkRecap } from "./recap/checks";
import { recapLens } from "./recap/lenses";
import {
  failedRecap,
  type RecapResult,
  recapReason,
  recapUtterances,
  skippedRecap,
} from "./recap/run";
import { submitRecapInput } from "./recap/schema";
import { submitProposalsInput } from "./schema";
import { type RunTurnInput, sessionErrorFor, TURN_OUTCOMES, type TurnResult } from "./turn";
import { understandTurn } from "./understand";
import { hasTokens } from "./usage";

type Llm = { provider: LlmProvider; model: string };
function decoded(report: DeviceProviderResult): unknown {
  if (report.status !== "ok") return undefined;
  try {
    const draft: unknown = JSON.parse(report.draftJson);
    return containsKeyShape(JSON.stringify(draft)) ? undefined : draft;
  } catch {
    return undefined;
  }
}
function deviceFailure(report: DeviceProviderResult, valid: boolean): TurnResult["failure"] {
  if (report.status === "error") {
    if (report.error === "timeout") return { code: "provider_error", detail: "timeout" };
    return { code: report.error, detail: "device_report" };
  }
  return valid ? null : { code: "invalid_output", detail: "device_report" };
}

function estimate(llm: Llm, report: DeviceProviderResult): UsageRecordedV1 | null {
  const price = findLlmPrice(LLM_PRICES, llm.provider, llm.model);
  if (!price) throw new RangeError("Unsupported model");
  const usage = report.usage;
  if (!hasTokens(usage)) return null;
  return {
    usageId: uuidv7(),
    kind: "llm",
    measurement: "device_reported",
    provider: llm.provider,
    model: llm.model,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    ...(usage.cachedInputTokens ? { cachedInputTokens: usage.cachedInputTokens } : {}),
    costUsd: llmCostUsd(usage, price),
    priceTable: LLM_PRICES.date,
  };
}
/** Treat the browser's tool arguments as untrusted model output. All record IDs, evidence and policy decisions are assigned here. */
export function materializeDeviceTurn(
  input: Pick<RunTurnInput, "turnId" | "utterances" | "session" | "callTime" | "timeZone"> & {
    llm: Llm;
    result: DeviceProviderResult;
  },
): TurnResult {
  const { result: report } = input;
  const utterances = input.utterances.filter((u) => u.witness !== "unbiased");
  const parsed = submitProposalsInput.safeParse(decoded(report));
  const failure = deviceFailure(report, parsed.success);
  // A failed turn proposes nothing, not even a question about a stage it says.
  const answered = !failure && parsed.success;
  const understood = understandTurn(answered ? parsed.data.proposals : [], {
    utterances: answered ? utterances : [],
    session: input.session,
    callTime: input.callTime,
    timeZone: input.timeZone,
  });
  const proposals = understood.proposals.map((draft) => ({ proposalId: uuidv7(), ...draft }));
  const outcome =
    utterances.length === 0
      ? "nothing_to_propose"
      : failure
        ? TURN_OUTCOMES[failure.code]
        : proposals.length
          ? "proposals"
          : "nothing_to_propose";
  return {
    outcome,
    proposals,
    recent: understood.recent,
    links: proposals.flatMap((p, i) => {
      const link = understood.links[i];
      return link ? [{ proposalId: p.proposalId, target: p.target, ...link }] : [];
    }),
    usage: utterances.length ? estimate(input.llm, report) : null,
    completed: {
      turnId: input.turnId,
      utteranceIds: utterances.map((u) => u.utteranceId),
      outcome,
      proposalIds: proposals.map((p) => p.proposalId),
      attempts: report.attempts,
      llmMs: report.latencyMs,
      ...(report.rejections?.length ? { rejections: report.rejections } : {}),
    },
    failure,
    error: failure
      ? sessionErrorFor({
          code: failure.code,
          retryable: failure.code === "rate_limited" || failure.code === "provider_error",
        })
      : null,
  };
}
export function materializeDeviceRecap(
  request: RecapRequest,
  source: readonly UtteranceFinalV2[],
): RecapResult {
  const { llm, result: report } = request;
  const utterances = recapUtterances(source);
  const parsed = submitRecapInput.safeParse(decoded(report));
  const failure = deviceFailure(report, parsed.success);
  const checked =
    utterances.length && !failure && parsed.success
      ? checkRecap(parsed.data, utterances, recapLens(request.lens ?? null))
      : null;
  const recap = checked
    ? {
        recapId: uuidv7(),
        outcome: "created" as const,
        reason: null,
        llm,
        sentences: [...checked.sentences],
        dropped: checked.dropped,
        lens: checked.lens,
      }
    : utterances.length
      ? failedRecap(recapReason(failure ?? { code: "invalid_output", detail: "device_report" }), {
          llm,
        })
      : skippedRecap("no_speech", { llm });
  return {
    recap,
    usage: utterances.length ? estimate(llm, report) : null,
    failure,
    trace: checked?.trace ?? [],
    attempts: report.attempts,
    latencyMs: report.latencyMs,
  };
}
