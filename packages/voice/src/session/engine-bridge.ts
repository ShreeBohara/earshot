// Wires a voice engine to a SessionClient: finals go out as `utterance`, turn ends as `turn_end`
// with this turn's LLM key (or, for a spoken correction armed for the turn, as `correct`, Phase 5
// WP13), and closed speech sockets as `usage`. Partials, levels, and engine
// states stay on the device: they're for the screen, never for SessionDO (spec §4.1).
//
// With a second witness (Phase 4 WP9), each turn whose `turn_end` went out is handed to it with
// the turn's audio (`turn_audio`, which never leaves the browser but for the witness's provider)
// and the span of its finals, and it sends the turn's `witness` message itself.
import type { DeviceProviderResult, LlmProvider, UtteranceFinalV2 } from "@earshot/core";
import type { VoiceEngine } from "../engine";
import { fitUtterance } from "../stt/normalize";
import type { CorrectionDelivery, SendCorrectionInput, SessionClient } from "./client";
import type { SessionWitness } from "./witness";

/**
 * A spoken correction waiting for its turn (Phase 5 WP13): the turn that ends next is its words,
 * sent as `correct` instead of `turn_end`, with no extraction and no key.
 */
export interface ArmedCorrection extends Omit<SendCorrectionInput, "turnId" | "typed"> {
  /** Told how the correction went: the screen shows the new card, or what it couldn't read. */
  readonly settled: (delivery: CorrectionDelivery) => void;
}

export interface EngineBridgeOptions {
  /** The LLM the turn's extraction uses. */
  readonly llm: () => { readonly provider: LlmProvider; readonly model: string };
  /** Runs the turn’s on-device provider call and delivers its bound result in turn order. */
  readonly extract: (
    turnId: string,
    utterances: readonly UtteranceFinalV2[],
    deliver: (result: DeviceProviderResult) => void,
  ) => void;
  /**
   * The session's second witness, shared by every engine the session runs. Without one, no turn
   * gets a `witness` message.
   */
  readonly witness?: Pick<SessionWitness, "finalHeard" | "turnEnded" | "turnDropped" | "turnAudio">;
  /**
   * The spoken correction armed for the next turn, taken (and so disarmed) when a turn ends, or
   * undefined: then the turn is an ordinary one.
   */
  readonly takeCorrection?: () => ArmedCorrection | undefined;
}

/** Sends the engine's finals, turn ends, and usage through `client`. Returns the unsubscribe. */
export function connectEngine(
  engine: Pick<VoiceEngine, "on">,
  client: Pick<
    SessionClient,
    "sendUtterance" | "sendTurnEnd" | "sendUsage" | "reportIssue" | "sendCorrection"
  >,
  options: EngineBridgeOptions,
): () => void {
  const { witness } = options;
  const finals = new Map<string, UtteranceFinalV2[]>();
  return engine.on((event) => {
    switch (event.type) {
      case "final":
        for (const part of fitUtterance(event.utterance)) {
          if (client.sendUtterance(event.turnId, part) !== null) {
            const parts = finals.get(event.turnId) ?? [];
            parts.push(part);
            finals.set(event.turnId, parts);
          }
        }
        witness?.finalHeard(event.turnId, event.utterance);
        return;
      case "turn_end": {
        // A spoken correction's words: `correct` instead of `turn_end`, with no key and no witness.
        const utterances = finals.get(event.turnId) ?? [];
        finals.delete(event.turnId);
        const correction = options.takeCorrection?.();
        if (correction) {
          witness?.turnDropped(event.turnId);
          const { settled, ...fields } = correction;
          void client.sendCorrection({ ...fields, turnId: event.turnId }).then(settled);
          return;
        }
        const llm = options.llm();
        options.extract(event.turnId, utterances, (result) => {
          const id = client.sendTurnEnd({
            turnId: event.turnId,
            trigger: event.trigger,
            llm,
            result,
          });
          if (id === null) witness?.turnDropped(event.turnId);
          else witness?.turnEnded(event.turnId);
        });
        return;
      }
      case "turn_audio":
        witness?.turnAudio(event.turnId, event.audio);
        return;
      case "usage":
        client.sendUsage(event);
        return;
      default:
        return; // partials, levels, states, errors: the screen's, not SessionDO's
    }
  });
}
