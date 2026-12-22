// A keyless device for the session tests. Recorded tool arguments travel over the test socket;
// the Worker still has to check their binding, assign IDs, link records and validate quotations.

import { recapLens } from "@earshot/agent/recap/lenses";
import {
  type Cassette,
  cassette,
  DEMO_UTTERANCES,
  scriptedRecapInput,
} from "@earshot/agent/testing";
import {
  type ClientMessage,
  type DeviceProviderResult,
  deviceInputHash,
  type UtteranceFinalV2,
} from "@earshot/core";
import { evalCassette } from "@earshot/evals/cassettes";

const empty = {
  inputTokens: 0,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
};
export const fixtureResult: DeviceProviderResult = {
  status: "ok",
  inputHash: "fixture",
  draftJson: "{}",
  attempts: 0,
  usage: empty,
  latencyMs: 0,
};
type Fixture = {
  turns: Map<string, { turnId: string; utterance: UtteranceFinalV2 }>;
  cassette?: string | null;
  recapMode?: string;
};
const devices = new Map<string, Fixture>();
export function deviceFor(id: string): Fixture {
  let device = devices.get(id);
  if (!device) {
    device = { turns: new Map() };
    devices.set(id, device);
  }
  return device;
}
type Body = {
  content?: { type: string; input: unknown }[];
  choices?: {
    message?: { content?: string; tool_calls?: { function: { arguments: string } }[] };
  }[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    prompt_tokens?: number;
    completion_tokens?: number;
  };
};
function readTurn(
  name: string | undefined,
  provider: "groq" | "anthropic",
  utterances: UtteranceFinalV2[],
  inputHash: string,
): DeviceProviderResult {
  const words = utterances.map((u) => u.text);
  const base = { inputHash, latencyMs: 0, usage: { ...empty }, attempts: 0 };
  if (!words.length) return { ...base, status: "ok", draftJson: '{"proposals":[]}' };
  const index = DEMO_UTTERANCES.findIndex((u) => words.includes(u.text));
  const choice = name ?? (index >= 0 ? `demo-turn-${index + 1}` : null);
  if (!choice) return { ...base, status: "error", error: "provider_error" };
  const file: Cassette = /^d\d{3}$/.test(choice)
    ? evalCassette(provider, choice)
    : cassette(provider, choice);
  const matches = file.interactions.filter((i) =>
    words.every((word) =>
      JSON.stringify(i.request.excerpt).includes(JSON.stringify(word).slice(1, -1)),
    ),
  );
  const responses = matches.length ? matches : file.interactions;
  let result: DeviceProviderResult = { ...base, status: "error", error: "invalid_output" };
  for (const { response } of responses) {
    base.attempts++;
    const body = response.body as Body;
    base.usage.inputTokens += body.usage?.input_tokens ?? body.usage?.prompt_tokens ?? 0;
    base.usage.outputTokens += body.usage?.output_tokens ?? body.usage?.completion_tokens ?? 0;
    const args = body.content?.find((c) => c.type === "tool_use")?.input;
    const json =
      args === undefined
        ? (body.choices?.[0]?.message?.tool_calls?.[0]?.function.arguments ??
          body.choices?.[0]?.message?.content)
        : JSON.stringify(args);
    result = json
      ? { ...base, status: "ok", draftJson: json }
      : {
          ...base,
          status: "error",
          error:
            response.status === 401
              ? "key_rejected"
              : response.status === 429
                ? "rate_limited"
                : response.status >= 500
                  ? "provider_error"
                  : "invalid_output",
        };
  }
  return result;
}
export async function fixtureFrame(sid: string, device: Fixture, frame: object): Promise<object> {
  const m = frame as ClientMessage;
  if (m.t === "utterance") {
    device.turns.set(m.utterance.utteranceId, { turnId: m.turnId, utterance: m.utterance });
    return frame;
  }
  if (m.t !== "turn_end" && m.t !== "end") return frame;
  const request = m.t === "end" ? m.recap : m;
  if (request?.result !== fixtureResult) return frame;
  const turnId = m.t === "turn_end" ? m.turnId : null;
  const lens = m.t === "end" ? m.recap?.lens : null;
  const utterances = [...device.turns.values()]
    .filter(
      (row) =>
        (turnId === null || turnId === row.turnId) &&
        row.utterance.witness !== "unbiased" &&
        (turnId !== null || row.utterance.text.trim() !== ""),
    )
    .map((row) => row.utterance);
  const inputHash = await deviceInputHash({
    sessionId: sid,
    turnId,
    llm: request.llm,
    lens,
    utterances,
  });
  if (m.t === "turn_end")
    return {
      ...m,
      result: readTurn(device.cassette ?? undefined, request.llm.provider, utterances, inputHash),
    };
  const draft = scriptedRecapInput(
    utterances.map((u) => u.text),
    recapLens(lens)?.fields.map((f) => f.id) ?? [],
    device.recapMode === "invalid" ? "invalid" : "quotes",
  );
  const base = {
    inputHash,
    attempts: utterances.length ? 1 : 0,
    latencyMs: 0,
    usage: {
      ...empty,
      inputTokens: utterances.length ? 12 : 0,
      outputTokens: utterances.length ? 10 : 0,
    },
  };
  const result: DeviceProviderResult =
    device.recapMode === "timeout"
      ? { ...base, status: "error", error: "timeout" }
      : device.recapMode === "error"
        ? { ...base, status: "error", error: "provider_error" }
        : { ...base, status: "ok", draftJson: JSON.stringify(draft) };
  return { ...m, recap: { ...request, result } };
}
