import { type DeviceProviderResult, deviceInputHash, uuidv7 } from "@earshot/core";
import { describe, expect, it } from "vitest";
import {
  ANTHROPIC,
  endMessage,
  GROQ,
  newSession,
  open,
  startMessage,
  utteranceMessage,
  utteranceOf,
} from "./helpers";

const usage = {
  inputTokens: 200,
  cachedInputTokens: 10,
  cacheWriteTokens: 0,
  outputTokens: 50,
  reasoningTokens: 0,
};
const report = (inputHash: string, draft: unknown): DeviceProviderResult => ({
  status: "ok",
  attempts: 1,
  latencyMs: 2,
  inputHash,
  usage,
  draftJson: JSON.stringify(draft),
});
describe("device result boundary", () => {
  it("refuses results for other sessions, turns, words and models; prices one accepted report once", async () => {
    const { ids, socket } = await open();
    await socket.request(startMessage());
    const turnId = uuidv7(),
      utterance = utteranceOf("Nothing to update.");
    await socket.request(utteranceMessage(turnId, utterance));
    const input = { sessionId: ids.sid, turnId, llm: ANTHROPIC, utterances: [utterance] };
    const frame = async (
      binding: Parameters<typeof deviceInputHash>[0],
      llm: typeof ANTHROPIC | typeof GROQ = ANTHROPIC,
    ) => ({
      t: "turn_end",
      msgId: uuidv7(),
      turnId,
      trigger: "manual",
      llm,
      result: report(await deviceInputHash(binding), { proposals: [] }),
    });
    for (const invalid of [
      await frame({ ...input, sessionId: newSession().sid }),
      await frame({ ...input, turnId: uuidv7() }),
      await frame({ ...input, utterances: [{ ...utterance, text: "Other words." }] }),
      await frame({ ...input, llm: GROQ }, GROQ),
    ]) {
      socket.send(invalid);
      expect(await socket.error(invalid.msgId)).toMatchObject({ code: "bad_message" });
    }
    expect(socket.eventsOf("usage.recorded")).toHaveLength(0);
    const accepted = await frame(input);
    const ack = await socket.request(accepted);
    await socket.request({ ...accepted, msgId: uuidv7() });
    expect(socket.eventsOf("turn.completed")).toHaveLength(1);
    expect(socket.eventsOf("usage.recorded")).toHaveLength(1);
    expect(socket.eventsOf("usage.recorded")[0]?.payload).toMatchObject({
      measurement: "device_reported",
      costUsd: 0.0000441,
    });
    expect(ack.seq).toBe(socket.eventsOf("turn.completed")[0]?.seq);
    const late = utteranceMessage(turnId, utteranceOf("These words arrived after completion."));
    socket.send(late);
    expect(await socket.error(late.msgId)).toMatchObject({ code: "bad_message" });
    socket.close();
  });
  it("filters invented recap quotes and refuses a result bound to a different lens", async () => {
    for (const valid of [true, false]) {
      const { socket, ids } = await open();
      await socket.request(startMessage());
      const utterance = utteranceOf("The meeting ended on time.");
      await socket.request(utteranceMessage(uuidv7(), utterance));
      const inputHash = await deviceInputHash({
        sessionId: ids.sid,
        turnId: null,
        llm: ANTHROPIC,
        lens: valid ? "meddic" : "bant",
        utterances: [utterance],
      });
      const draft = {
        sentences: [
          { kind: "headline", text: utterance.text, quotes: [utterance.text] },
          { kind: "next_step", text: "Purchase approved.", quotes: ["Purchase approved."] },
        ],
        lens: null,
      };
      await socket.request(
        endMessage({ llm: ANTHROPIC, lens: "meddic", result: report(inputHash, draft) }),
      );
      await socket.waitFor((m) => m.t === "event" && m.event.type === "recap.created");
      const recap = socket.eventsOf("recap.created")[0]?.payload;
      if (valid) {
        expect(recap).toMatchObject({
          outcome: "created",
          dropped: 1,
          sentences: [{ text: utterance.text }],
        });
      } else {
        expect(recap).toMatchObject({ outcome: "failed", reason: "invalid_output", sentences: [] });
        expect(socket.eventsOf("usage.recorded")).toHaveLength(0);
      }
      socket.close();
    }
  });
});
