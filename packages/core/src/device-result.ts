import { z } from "zod";
import { MAX_MODEL_REJECTIONS, ModelRejection } from "./contracts/events/model-rejection";

/** Transport limits for untrusted, device-reported provider output. */
const count = z.int().min(0).max(2_000_000);
const common = {
  inputHash: z.string().regex(/^[a-f0-9]{64}$/),
  attempts: z.int().min(0).max(6),
  latencyMs: z.int().min(0).max(120_000),
  usage: z
    .strictObject({
      inputTokens: count,
      cachedInputTokens: count,
      cacheWriteTokens: count,
      outputTokens: count,
      reasoningTokens: count,
    })
    .refine(
      (u) =>
        u.cachedInputTokens + u.cacheWriteTokens <= u.inputTokens &&
        u.reasoningTokens <= u.outputTokens,
    ),
  /** Why answers were rejected on the way (a turn's only): fixed codes and field names. */
  rejections: z.array(ModelRejection).max(MAX_MODEL_REJECTIONS).optional(),
};
export const DeviceProviderResult = z.discriminatedUnion("status", [
  z.strictObject({
    ...common,
    status: z.literal("ok"),
    draftJson: z
      .string()
      .min(2)
      .max(49152)
      .refine((v) => new TextEncoder().encode(v).byteLength <= 49152),
  }),
  z.strictObject({
    ...common,
    status: z.literal("error"),
    error: z.enum([
      "invalid_output",
      "key_rejected",
      "rate_limited",
      "provider_error",
      "refused",
      "cancelled",
      "timeout",
    ]),
  }),
]);
export type DeviceProviderResult = z.infer<typeof DeviceProviderResult>;
/** Fingerprints the exact ordered input; this detects stale reports and is not an attestation. */
export async function deviceInputHash(input: {
  sessionId: string;
  turnId: string | null;
  llm: { provider: string; model: string };
  lens?: string | null;
  utterances: readonly { utteranceId: string; text: string }[];
}): Promise<string> {
  const text = JSON.stringify([
    "earshot.device-result.v1",
    input.sessionId,
    input.turnId,
    input.llm.provider,
    input.llm.model,
    input.lens ?? null,
    input.utterances.map((u) => [u.utteranceId, u.text]),
  ]);
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
  );
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Shared with the session worker so capture refuses a provider call before spending the user's tokens. */
export const DEVICE_CALL_LIMITS = Object.freeze({
  turnsPerWindow: 30,
  turnWindowMs: 10 * 60_000,
  captureMs: 30 * 60_000,
});
