// Development and end-to-end runs only. lib/capture imports this module only behind
// `process.env.NODE_ENV === "development"`, so it never reaches a production bundle; the Worker
// bundle check looks for FAKE_STT_MARKER to make sure.
import { createCassetteFetch, scriptedRecapFetch } from "@earshot/agent/testing/device";
import {
  createFakeSttAdapter,
  createFakeWitness,
  FAKE_STT_MARKER,
  type FakeSttAdapter,
  type FakeSttTurn,
  fakeCredential,
} from "@earshot/voice/testing";
import {
  FAKE_STATS_GLOBAL,
  FAKE_TIMING_GLOBAL,
  FAKE_WITNESS_GLOBAL,
  type FakeScenario,
  type FakeTiming,
  type FakeVoice,
  type FakeVoiceStats,
  type FakeWitnessScript,
} from "../fake";

/** Each scripted line is spread over this much audio from the start of its press. */
const LINE_MS = 1_200;

/** Hands-free: the quiet between lines, longer than any wait for the rest of a sentence. */
const HANDS_FREE_GAP_MS = 3_500;
/** Hands-free: the quiet after a line that ends it, as Deepgram's default is set. */
const HANDS_FREE_ENDPOINTING_MS = 1_300;

const normalize = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * The WAV's timing that the fake-microphone eval put on the page, if any. It must say the
 * scenario's lines, in order: otherwise the adapter would hear one script over another's audio.
 */
function wavTiming(scenario: FakeScenario): FakeTiming | undefined {
  const timing = (globalThis as Record<string, unknown>)[FAKE_TIMING_GLOBAL] as
    | FakeTiming
    | undefined;
  if (timing === undefined) return undefined;
  const lines = timing.turns?.map((turn) => normalize(turn.text)) ?? [];
  const expected = scenario.turns.map((turn) => normalize(turn.text));
  if (lines.length !== expected.length || lines.some((line, i) => line !== expected[i])) {
    throw new Error(
      `${FAKE_TIMING_GLOBAL} doesn't say scenario ${scenario.name}'s lines; the eval loaded another script's timing`,
    );
  }
  return timing;
}

/** The second witness's script the e2e test put on the page, if any. */
function witnessScript(): FakeWitnessScript | undefined {
  const script = (globalThis as Record<string, unknown>)[FAKE_WITNESS_GLOBAL] as
    | FakeWitnessScript
    | undefined;
  return Array.isArray(script?.turns) ? script : undefined;
}

export function createFakeVoice(scenario: FakeScenario): FakeVoice {
  const timing = wavTiming(scenario);
  // Push-to-talk: each press is the next turn ("presses" timeline), and its words count from
  // where the press's audio starts, so a WAV's absolute times work as they are.
  const turns: readonly FakeSttTurn[] = timing
    ? timing.turns.map((turn) => ({
        text: turn.text,
        startMs: turn.startMs,
        endMs: turn.endMs,
        words: turn.words,
      }))
    : scenario.turns.map((turn) => ({ text: turn.text, startMs: 0, endMs: LINE_MS }));
  const adapters: FakeSttAdapter[] = [];
  const stats = (): FakeVoiceStats => ({
    timing: timing ? "wav" : "fixed",
    adapters: adapters.map((adapter) => {
      const { samplesReceived, bytesReceived, finalizes, turnsEmitted } = adapter.stats();
      return { samplesReceived, bytesReceived, finalizes, turnsEmitted };
    }),
  });
  (globalThis as Record<string, unknown>)[FAKE_STATS_GLOBAL] = stats;
  const longest = Math.max(LINE_MS, ...turns.map((turn) => turn.endMs - turn.startMs));
  return {
    scenario,
    modelFetch: (operation) =>
      operation === "recap"
        ? scriptedRecapFetch({ provider: scenario.llm.provider })
        : scenario.cassette
          ? createCassetteFetch(scenario.cassette)
          : async () => {
              throw Error("Missing fixture");
            },
    providers: { speechToText: { provider: "fake", model: "fake" }, llm: scenario.llm },
    turnKey: `${FAKE_STT_MARKER}.placeholder-turn-key`,
    holdMs: longest + 400,
    createAdapter: ({ turn: fromTurn, mode, audioClockMs }) => {
      const left = turns.slice(fromTurn);
      const adapter = createFakeSttAdapter(
        mode === "hands_free"
          ? {
              script: {
                turns: left.map(({ text }, index) => {
                  const startMs = audioClockMs + index * (LINE_MS + HANDS_FREE_GAP_MS);
                  return { text, startMs, endMs: startMs + LINE_MS };
                }),
              },
              timeline: "absolute",
              endpointingMs: HANDS_FREE_ENDPOINTING_MS,
            }
          : {
              script: { turns: left },
              // Push-to-talk ends each line on release; the fake never ends one by itself.
              endpointingMs: 10 * 60 * 1000,
            },
      );
      adapters.push(adapter);
      return adapter;
    },
    credential: () => fakeCredential("assemblyai"),
    createWitness: () => {
      const script = witnessScript();
      if (!script) return null;
      // Each press's line as the witness hears it, timed as the fake adapter times the biased
      // stream's, so the two line up on the session's clock.
      return createFakeWitness({
        script: {
          turns: turns.map((turn, index) => ({
            text: script.turns[index] ?? turn.text,
            startMs: turn.startMs,
            endMs: turn.endMs,
          })),
        },
        lineMs: LINE_MS,
      });
    },
  };
}
