// The capture controller end to end on WP8's fakes: an in-memory SessionDO, the fake adapter, a
// scripted capture source, and a manual clock. No browser, no network, no provider.
import type { HeldContacts } from "@earshot/agent/held";
import type { RecapLensId } from "@earshot/core";
import type { StoredKeyMeta } from "@earshot/keys";
import {
  createDebriefEngine,
  type DebriefEngineOptions,
  type SttAdapter,
  SttConnectError,
  type WitnessRunner,
} from "@earshot/voice";
import { createSessionClient } from "@earshot/voice/session";
import {
  createFakeSttAdapter,
  createFakeWitness,
  FakeCaptureSource,
  FakePageLifecycle,
  FakeSessionServer,
  type FakeSessionServerOptions,
  NO_TARGET,
  settle,
} from "@earshot/voice/testing";
import { describe, expect, it } from "vitest";
import { SpokenConfirmations } from "@/lib/capture/audio-out";
import {
  type CaptureClips,
  CaptureController,
  type CaptureDeps,
  canSpeakCorrections,
} from "@/lib/capture/controller";
import { createFakeVoice } from "@/lib/capture/dev/fake-voice";
import type { FakeScenario } from "@/lib/capture/fake";
import { listeningOf } from "@/lib/capture/talk-mode";
import type { WitnessSetting } from "@/lib/capture/witness";
import { decisionReview, undoReview } from "@/lib/inbox/review";
import { socketSink } from "@/lib/inbox/sinks";
import { ManualClock } from "./support/manual-clock";

const SESSION_ID = "0000000a-0000-7000-8000-0000000ca901";

const SCENARIO: FakeScenario = {
  version: 1,
  name: "test",
  startedAt: "2026-11-10T19:15:00.000Z",
  timeZone: "America/Los_Angeles",
  entities: [{ id: "co_1", kind: "company", name: "Acme Corp", aliases: ["Acme"] }],
  focusEntityId: "co_1",
  llm: { provider: "anthropic", model: "claude-haiku-5-5" },
  turns: [{ text: "Met Dana Lee at Acme Corp" }, { text: "That is all" }],
};

/** For runs with a third engine, which says a third line. */
const THREE_LINES: FakeScenario = {
  ...SCENARIO,
  turns: [...SCENARIO.turns, { text: "Dana Lee wants the pricing deck by Friday" }],
};

type DeviceKnown = Extract<
  Parameters<NonNullable<CaptureDeps["modelCall"]>>[0],
  { turnId: string }
>["known"];

function setup(
  options: {
    keys?: StoredKeyMeta[];
    clockOffset?: () => number;
    revealed?: string;
    sessionStatus?: number;
    /** Hold the microphone prompt open until `grantMicrophone()`. */
    holdMicrophone?: boolean;
    /** For real mode: the speech-to-text adapter the picked option gets. */
    adapter?: () => SttAdapter;
    /** The device's second-witness answer; absent, the app wires no witness. */
    witnessSetting?: WitnessSetting | null;
    createWitness?: (key: () => Promise<string | undefined>) => WitnessRunner;
    /** Evidence clips (Phase 5 WP9); absent, the app wires none. */
    clips?: CaptureClips;
    /** The device's recap lens (Phase 5 WP10); absent, the app wires none. */
    recapLens?: RecapLensId | null;
    /** The device's last way of talking (ADR 0065); absent, the app keeps none. */
    talkMode?: CaptureDeps["talkMode"];
    /** How the fake SessionDO reads a correction (Phase 5 WP13); absent, it changes nothing. */
    correct?: FakeSessionServerOptions["correct"];
    /** Runs before the fake model answers a turn, with what the controller asked it. */
    beforeModel?: (call: Parameters<NonNullable<CaptureDeps["modelCall"]>>[0]) => Promise<void>;
    /** What the route says the CRM holds on the contacts (ADR-0071); absent, as before it did. */
    held?: HeldContacts;
  } = {},
) {
  const clock = new ManualClock();
  const server = new FakeSessionServer({
    sessionId: SESSION_ID,
    ...(options.correct ? { correct: options.correct } : {}),
    propose: (turn) =>
      turn.utterances
        .filter((u) => u.text.includes("Dana"))
        .map((u) => ({
          type: "contact" as const,
          target: { ...NO_TARGET, decision: "new" as const, kind: "contact" as const, p: 1 },
          fields: {
            name: {
              value: "Dana Lee",
              evidence: {
                utteranceId: u.utteranceId,
                span: [4, 12] as [number, number],
                audioMs: [u.startMs, u.endMs] as [number, number],
                confidence: u.confidence,
              },
            },
          },
          riskFlags: [{ kind: "new_entity" as const, field: "target" }],
        })),
  });
  /** One per engine, as each engine starts its own capture graph and closes it when it stops. */
  const captures: FakeCaptureSource[] = [];
  /** What each engine was made with, in order. */
  const engines: DebriefEngineOptions[] = [];
  const routes: { url: string; body: unknown }[] = [];
  const ticket = () => server.issueTicket();
  const fetchStub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    routes.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url === "/api/sessions") {
      if (options.sessionStatus) {
        return Response.json(
          { error: "too_many_requests", message: "Slow down.", retryAfterSeconds: 120 },
          { status: options.sessionStatus },
        );
      }
      const first = ticket();
      return Response.json(
        {
          sessionId: SESSION_ID,
          ticket: first.ticket,
          ticketExpiresAt: first.ticketExpiresAt,
          edgeUrl: server.edgeUrl,
          entities: [{ id: "crm-1", kind: "company", name: "Real CRM Co", aliases: [] }],
          focusEntityId: "crm-1",
          keyterms: { assemblyai: ["Real CRM Co"], deepgram: ["Real CRM Co"] },
          ...(options.held ? { held: options.held } : {}),
        },
        { status: 201 },
      );
    }
    if (url.endsWith("/ticket")) {
      const next = ticket();
      return Response.json(next);
    }
    if (url === `/api/sessions/${SESSION_ID}/reviews`) {
      // The web route, once the session is sealed: it writes what it's sent.
      const body = JSON.parse(String(init?.body)) as {
        reviews: { reviewId: string }[];
        snoozes: { snoozeId: string }[];
      };
      return Response.json({
        sessionId: SESSION_ID,
        reviews: body.reviews.map((review, index) => ({
          id: review.reviewId,
          seq: 100 + index,
          recorded: "now",
        })),
        snoozes: body.snoozes.map((snooze, index) => ({
          id: snooze.snoozeId,
          seq: 200 + index,
          recorded: "now",
        })),
        lastSeq: 300,
      });
    }
    if (url.startsWith("https://streaming.assemblyai.com/v3/token?"))
      return Response.json({ token: "synthetic-temporary-token" });
    throw new Error(`unexpected request ${url}`);
  }) as typeof fetch;

  let micOpen = false;
  let grant: (() => void) | undefined;
  const chimes: number[] = [];
  const deps: CaptureDeps = {
    fetch: fetchStub,
    modelCall: async (call) => {
      await options.beforeModel?.(call);
      return {
        status: "ok",
        inputHash: "1".repeat(64),
        attempts: 1,
        latencyMs: 1,
        usage: {
          inputTokens: 1,
          outputTokens: 1,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
        },
        draftJson: '{"proposals":[]}',
      };
    },
    keys: {
      list: async () => options.keys ?? [],
      reveal: async () => options.revealed,
    },
    openMicrophone: async () => {
      if (options.holdMicrophone) await new Promise<void>((resolve) => (grant = resolve));
      micOpen = true;
      return {
        stream: {} as MediaStream,
        close: () => {
          micOpen = false;
        },
      };
    },
    createAudioContext: () => undefined,
    createEngine: (engineOptions) => {
      engines.push(engineOptions);
      return createDebriefEngine(engineOptions);
    },
    createClient: createSessionClient,
    createAdapter: () => {
      if (options.adapter) return options.adapter();
      throw new Error("real adapters aren't used here");
    },
    ...(options.witnessSetting !== undefined
      ? { witnessSetting: () => options.witnessSetting ?? null }
      : {}),
    ...(options.createWitness ? { createWitness: options.createWitness } : {}),
    ...(options.clips ? { clips: options.clips } : {}),
    ...(options.talkMode ? { talkMode: options.talkMode } : {}),
    ...(options.recapLens !== undefined ? { recapLens: () => options.recapLens ?? null } : {}),
    clock: () => clock.now() + (options.clockOffset?.() ?? 0),
    now: () => new Date("2026-11-19T12:00:00.000Z"),
    timeZone: () => "Europe/Lisbon",
    online: () => true,
    ios: false,
    speech: new SpokenConfirmations(undefined),
    chime: () => chimes.push(clock.now()),
    timers: {
      setTimeout: (cb, ms) => clock.setTimeout(cb, ms),
      clearTimeout: (h) => clock.clearTimeout(h),
    },
    clientOptions: {
      socket: server.factory,
      clock,
      random: () => 0.5,
      page: new FakePageLifecycle(),
    },
    engineOptions: {
      capture: (captureOptions) => {
        const source = new FakeCaptureSource();
        captures.push(source);
        return source.factory()(captureOptions);
      },
      // Hands-free's VAD, which never hears speech here: the engine streams on arming regardless.
      vad: async () => ({ start: async () => {}, pause: async () => {}, destroy: async () => {} }),
      clock,
      random: () => 0.5,
    },
  };
  const controller = new CaptureController(deps);
  return {
    clock,
    server,
    /** The capture source of the engine started last. */
    get capture(): FakeCaptureSource {
      const source = captures.at(-1);
      if (!source) throw new Error("no engine has started yet");
      return source;
    },
    controller,
    routes,
    chimes,
    engines,
    micOpen: () => micOpen,
    grantMicrophone: () => grant?.(),
  };
}

/** Speaks `ms` into the running engine's microphone, in real time, without pressing anything. */
async function speak(t: ReturnType<typeof setup>, ms: number) {
  for (let done = 0; done < ms; done += 32) {
    t.capture.speak(32);
    await t.clock.advance(32);
  }
}

/** One push-to-talk turn, through its answer. Returns when push-to-talk went up. */
async function talk(t: ReturnType<typeof setup>, ms: number): Promise<number> {
  t.controller.press();
  await speak(t, ms);
  const releasedAt = t.clock.now();
  t.controller.release(releasedAt);
  await t.clock.advance(1_500);
  await settle(100);
  await t.clock.advance(300);
  return releasedAt;
}

describe("CaptureController in fake mode", () => {
  it("stops a turn before calling the model when the session time budget expires", async () => {
    let offset = 0;
    const t = setup({ clockOffset: () => offset });
    const fake = createFakeVoice(SCENARIO);
    t.controller.start({ selection: null, fake });
    await settle(100);
    await t.clock.advance(200);
    offset = 30 * 60_000;
    await talk(t, fake.holdMs);
    expect(t.server.received.filter((m) => m.t === "turn_end")).toHaveLength(0);
    expect(t.controller.getState().store?.getState().issues).toContainEqual(
      expect.objectContaining({ code: "duration_limit" }),
    );
    t.controller.dispose();
  });

  it("runs a debrief: start with the scenario's context, a turn per press, marks, and the end", async () => {
    const t = setup();
    const fake = createFakeVoice(SCENARIO);
    t.controller.start({ selection: null, fake });
    await settle(100);
    await t.clock.advance(200);
    expect(t.controller.getState().phase).toBe("live");
    expect(t.controller.getState().capture.state).toBe("armed");
    expect(t.micOpen()).toBe(true);
    expect(t.routes[0]).toEqual({
      url: "/api/sessions",
      body: {
        mode: "debrief",
        engine: "cascaded",
        providers: { speechToText: { provider: "fake", model: "fake" }, llm: SCENARIO.llm },
      },
    });
    // The cassettes were recorded with the scenario's entities, open account, call time, and
    // zone, not the CRM's.
    const [start] = t.server.received.filter((m) => m.t === "start");
    expect(start).toMatchObject({
      entities: SCENARIO.entities,
      focusEntityId: SCENARIO.focusEntityId,
      startedAt: SCENARIO.startedAt,
      timeZone: SCENARIO.timeZone,
    });

    await talk(t, fake.holdMs);
    const state = t.controller.getState();
    const session = state.store?.getState();
    expect(session?.projections.utterances.map((u) => u.text)).toEqual([
      "Met Dana Lee at Acme Corp",
    ]);
    expect(session?.projections.proposals.map((p) => p.type)).toEqual(["contact"]);
    expect(state.turnsSent).toBe(1);
    expect(state.fake?.nextLine).toBe("That is all");
    const turnEnds = t.server.received.filter((m) => m.t === "turn_end");
    expect(turnEnds).toHaveLength(1);
    expect(turnEnds[0]).toMatchObject({
      result: expect.objectContaining({ inputHash: expect.any(String) }),
      llm: SCENARIO.llm,
      trigger: "ptt_release",
    });

    // The card's paint is the turn's last mark; the metric follows it, once.
    const proposalId = session?.projections.proposals[0]?.proposalId ?? "";
    t.controller.cardPainted(proposalId, t.clock.now() + 12);
    t.controller.cardPainted(proposalId, t.clock.now() + 50);
    await settle(50);
    await t.clock.advance(300);
    const metrics = t.server.received.filter((m) => m.t === "metric");
    expect(metrics).toHaveLength(1);
    const marks = (metrics[0] as { marks: Record<string, number | string> }).marks;
    expect(marks.mode).toBe("push_to_talk");
    expect(Number(marks.speechEndMs)).toBeLessThanOrEqual(Number(marks.proposalMs));
    expect(Number(marks.proposalMs)).toBeLessThanOrEqual(Number(marks.paintMs));

    // A press with nothing to propose: the silent-response chime plays (output is safe here).
    await talk(t, fake.holdMs);
    expect(
      t.controller
        .getState()
        .store?.getState()
        .turns.map((turn) => turn.completed?.outcome),
    ).toEqual(["proposals", "nothing_to_propose"]);
    expect(t.chimes).toHaveLength(1);

    const ending = t.controller.end();
    await settle(100);
    await t.clock.advance(1_000);
    await ending;
    expect(t.controller.getState().phase).toBe("ended");
    expect(t.micOpen()).toBe(false);
    expect(t.server.received.some((m) => m.t === "end")).toBe(true);
    expect(JSON.stringify(t.server.received)).not.toContain(fake.turnKey);
    expect(JSON.stringify(t.controller.getState().store?.getState())).not.toContain(fake.turnKey);
    t.controller.dispose();
  });

  it("sends the account the rep chose, starts on its records, and shows it until the next debrief", async () => {
    const prompts: (string | null)[] = [];
    const t = setup({
      beforeModel: async (call) => {
        if (call.turnId !== null) prompts.push(call.openAccount);
      },
    });
    const fake = createFakeVoice({
      ...SCENARIO,
      entities: [
        ...SCENARIO.entities,
        { id: "co_2", kind: "company", name: "Real CRM Co", aliases: [] },
      ],
    });
    const account = { id: "crm-1", name: "Real CRM Co" };
    t.controller.start({ selection: null, fake, account });
    expect(t.controller.getState().account).toEqual(account);
    await settle(100);
    await t.clock.advance(200);
    expect(t.routes[0]?.body).toMatchObject({ selectedAccountId: "crm-1" });
    // The scenario's own record of that name, whose id its other records point at.
    expect(t.server.received.find((m) => m.t === "start")).toMatchObject({ focusEntityId: "co_2" });
    expect(t.controller.getState()).toMatchObject({ account, focusEntityId: "co_2" });
    // The prompt stays the one the cassettes were recorded with.
    await talk(t, fake.holdMs);
    expect(prompts).toEqual(["Acme Corp"]);
    const ending = t.controller.end();
    await settle(100);
    await t.clock.advance(1_000);
    await ending;
    expect(t.controller.getState().account).toEqual(account);
    t.controller.reset();
    expect(t.controller.getState()).toMatchObject({ account: null, focusEntityId: null });
    t.controller.dispose();
  });

  it("checks each turn's cards against what the CRM holds, and never tells the edge", async () => {
    const held = { salt: SESSION_ID, contacts: { "ct-1": { title: "a-fingerprint" } } };
    for (const given of [held, undefined]) {
      const known: DeviceKnown[] = [];
      const t = setup({
        ...(given ? { held: given } : {}),
        beforeModel: async (call) => {
          if (call.turnId !== null) known.push(call.known);
        },
      });
      const fake = createFakeVoice(SCENARIO);
      t.controller.start({ selection: null, fake });
      await settle(100);
      await t.clock.advance(200);
      await talk(t, fake.holdMs);
      await talk(t, fake.holdMs);
      expect(known).toHaveLength(2);
      if (given) {
        const [first, second] = known;
        expect(first).toMatchObject({ held, earlier: [], session: { focusEntityId: "co_1" } });
        expect(first?.session.index.byId.has("co_1")).toBe(true);
        // The first turn's card, so a second one that puts it back isn't dropped.
        expect(second?.earlier.map(({ type }) => type)).toEqual(["contact"]);
      } else {
        expect(known).toEqual([undefined, undefined]);
      }
      expect(JSON.stringify(t.server.received)).not.toContain("a-fingerprint");
      t.controller.dispose();
    }
  });

  it("shows no account, and says why, when the CRM no longer holds the one chosen", async () => {
    const t = setup();
    t.controller.start({
      selection: null,
      fake: createFakeVoice(SCENARIO),
      account: { id: "crm-gone", name: "Gone Co" },
    });
    await settle(100);
    await t.clock.advance(200);
    expect(t.controller.getState()).toMatchObject({ phase: "live", account: null });
    expect(t.controller.getState().activity).toContainEqual(
      expect.objectContaining({ text: expect.stringContaining("Gone Co isn't in your CRM now") }),
    );
    t.controller.dispose();
  });

  it("asks for the recap with the session's LLM, its key, and the device's lens, and folds it in (Phase 5 WP10)", async () => {
    const t = setup({ recapLens: "spiced" });
    const fake = createFakeVoice(SCENARIO);
    t.controller.start({ selection: null, fake });
    await settle(100);
    await t.clock.advance(200);
    await talk(t, fake.holdMs);
    const ending = t.controller.end();
    await settle(100);
    await t.clock.advance(1_000);
    await ending;
    const end = t.server.received.find((m) => m.t === "end");
    expect(end).toMatchObject({
      t: "end",
      recap: {
        llm: SCENARIO.llm,
        result: expect.objectContaining({ inputHash: expect.any(String) }),
        lens: "spiced",
      },
    });
    await settle(50);
    const recap = t.controller.getState().store?.getState().projections.session?.recap;
    expect(recap).toMatchObject({ outcome: "created", llm: SCENARIO.llm });
    t.controller.dispose();
  });

  it("closes a microphone granted after the debrief ended, and starts no engine", async () => {
    const t = setup({ holdMicrophone: true });
    t.controller.start({ selection: null, fake: createFakeVoice(SCENARIO) });
    await settle(100);
    await t.clock.advance(200);
    // The session is ready while the rep is still looking at the microphone prompt.
    expect(t.controller.getState().phase).toBe("live");
    expect(t.micOpen()).toBe(false);
    await t.controller.end();
    expect(t.controller.getState().phase).toBe("ended");

    t.grantMicrophone(); // the rep answers the prompt after ending
    await settle(100);
    await t.clock.advance(200);
    expect(t.micOpen()).toBe(false);
    expect(t.controller.getState().capture.state).not.toBe("armed");
    expect(t.server.received.some((m) => m.t === "utterance")).toBe(false);
  });

  it("pauses live updates on screen without stopping capture", async () => {
    const t = setup();
    t.controller.start({ selection: null, fake: createFakeVoice(SCENARIO) });
    await settle(100);
    await t.clock.advance(200);
    t.controller.togglePause();
    expect(t.controller.getState().paused).toBe(true);
    await talk(t, 1_600);
    const ui = t.controller.getState();
    expect(ui.frozen?.projections.utterances).toHaveLength(0);
    expect(ui.store?.getState().projections.utterances).toHaveLength(1);
    t.controller.togglePause();
    expect(t.controller.getState().frozen).toBeNull();
    t.controller.dispose();
  });

  it("carries the session's audio clock across `H`, so a new engine's utterances come after the old one's", async () => {
    const t = setup();
    const fake = createFakeVoice(THREE_LINES);
    t.controller.start({ selection: null, fake });
    await settle(100);
    await t.clock.advance(200);
    await talk(t, fake.holdMs); // engine 1, push-to-talk: 1,600 ms of audio

    t.controller.toggleHandsFree(); // engine 2, hands-free, streams 1,600 ms from arming
    await settle(100);
    await t.clock.advance(200);
    expect(t.controller.getState().capture.state).toBe("armed");
    await speak(t, fake.holdMs);
    t.controller.toggleHandsFree(); // engine 2 ends its turn as it stops; engine 3 is push-to-talk
    await settle(100);
    await t.clock.advance(1_500);
    await talk(t, fake.holdMs); // engine 3

    const utterances = t.controller.getState().store?.getState().projections.utterances ?? [];
    expect(utterances).toHaveLength(3);
    // Each engine's audio starts where the last one's stopped, not at 0 again.
    expect(utterances.map((u) => u.startMs)).toEqual([0, 1_600, 3_200]);
    for (let i = 1; i < utterances.length; i++) {
      expect(utterances[i]?.startMs).toBeGreaterThan(utterances[i - 1]?.endMs ?? Infinity);
    }
    t.controller.dispose();
  });

  it("carries the session's audio clock across a pause and resume", async () => {
    const t = setup();
    const fake = createFakeVoice(SCENARIO);
    t.controller.start({ selection: null, fake });
    await settle(100);
    await t.clock.advance(200);
    await talk(t, fake.holdMs);
    t.controller.pauseCapture();
    t.controller.resumeCapture(); // while the paused engine is still stopping
    await settle(100);
    await t.clock.advance(200);
    expect(t.controller.getState().capture.state).toBe("armed");
    await talk(t, fake.holdMs);
    const utterances = t.controller.getState().store?.getState().projections.utterances ?? [];
    expect(utterances.map((u) => [u.text, u.startMs])).toEqual([
      ["Met Dana Lee at Acme Corp", 0],
      ["That is all", 1_600],
    ]);
    t.controller.dispose();
  });

  it("counts and marks the turn that `H` ends mid-press, and moves on to the scenario's next line", async () => {
    const t = setup();
    const fake = createFakeVoice(THREE_LINES);
    t.controller.start({ selection: null, fake });
    await settle(100);
    await t.clock.advance(200);
    const utterances = () =>
      t.controller
        .getState()
        .store?.getState()
        .projections.utterances.map((u) => u.text);
    const paint = async () => {
      const proposals = t.controller.getState().store?.getState().projections.proposals ?? [];
      for (const proposal of proposals)
        t.controller.cardPainted(proposal.proposalId, t.clock.now());
      await settle(50);
      await t.clock.advance(300);
    };

    // `H` while push-to-talk is still held: the switch releases it, and the old engine ends the
    // turn as it stops.
    t.controller.press();
    await speak(t, fake.holdMs);
    const switchedAt = t.clock.now();
    t.controller.toggleHandsFree();
    await settle(100);
    await t.clock.advance(1_500);
    expect(t.controller.getState()).toMatchObject({
      mode: "hands_free",
      turnsSent: 1,
      fake: { nextLine: "That is all" },
    });
    expect(utterances()).toEqual(["Met Dana Lee at Acme Corp"]);
    // Its marks are whole, in its own mode, with the speech ending at the switch.
    await paint();
    const metrics = () =>
      t.server.received.flatMap((m) =>
        m.t === "metric" ? [{ turnId: m.turnId, ...m.marks }] : [],
      );
    expect(metrics()).toEqual([
      expect.objectContaining({ mode: "push_to_talk", speechEndMs: switchedAt }),
    ]);

    // The hands-free engine says the next line, not the first again, and its turn counts too.
    await speak(t, fake.holdMs);
    t.controller.toggleHandsFree();
    await settle(100);
    await t.clock.advance(1_500);
    expect(t.controller.getState()).toMatchObject({
      turnsSent: 2,
      fake: { nextLine: "Dana Lee wants the pricing deck by Friday" },
    });

    // So does engine 3, and its marks start from its own release, not the switch's.
    const releasedAt = await talk(t, fake.holdMs);
    await paint();
    expect(utterances()).toEqual([
      "Met Dana Lee at Acme Corp",
      "That is all",
      "Dana Lee wants the pricing deck by Friday",
    ]);
    expect(t.controller.getState()).toMatchObject({ turnsSent: 3, fake: { nextLine: null } });
    expect(metrics().map((marks) => [marks.mode, marks.speechEndMs])).toEqual([
      ["push_to_talk", switchedAt],
      ["push_to_talk", releasedAt],
    ]);
    t.controller.dispose();
  });
});

describe("CaptureController's tray after `end` (Phase 5 WP6)", () => {
  /** A review of the session's first card, as the tray sends it. */
  function trayReview(t: ReturnType<typeof setup>) {
    const proposal = t.controller.getState().store?.getState().projections.proposals[0];
    if (!proposal) throw new Error("no card");
    return decisionReview({
      proposal,
      entities: {},
      decision: "rejected",
      timing: { decisionMs: 800, handlingMs: 800 },
      input: "keyboard",
      surface: "tray",
    });
  }

  async function endedWithACard(t: ReturnType<typeof setup>) {
    const fake = createFakeVoice(SCENARIO);
    t.controller.start({ selection: null, fake });
    await settle(100);
    await t.clock.advance(200);
    await talk(t, fake.holdMs);
    const ending = t.controller.end();
    await settle(100);
    await t.clock.advance(1_000);
    await ending;
    expect(t.controller.getState().phase).toBe("ended");
  }

  const connection = (t: ReturnType<typeof setup>) =>
    t.controller.getState().store?.getState().connection.state;

  it("keeps the client open until the seal, takes the tray's reviews over the socket meanwhile, then hands over", async () => {
    const t = setup();
    await endedWithACard(t);
    const writer = t.controller.getState().reviews;
    expect(writer?.sessionId).toBe(SESSION_ID);
    // Long past `end`'s late events: still open for the tray, unlike before Phase 5.
    await t.clock.advance(20_000);
    expect(connection(t)).toBe("open");

    // A tray review in the grace goes over the socket, and SessionDO writes it.
    const sink = socketSink(writer as NonNullable<typeof writer>);
    const review = trayReview(t);
    const sent = sink.send(SESSION_ID, { reviews: [review], snoozes: [] });
    await settle(200);
    // With the seq SessionDO's ack says the write reached, for the tray's reconcile.
    await expect(sent).resolves.toEqual({ ok: true, seq: expect.any(Number) });
    expect(t.server.log.at(-1)?.payload).toMatchObject({ reviewId: review.reviewId });

    // The seal: the tray hands over, and the client closes once its late events are in.
    t.server.seal();
    await settle(200);
    expect(t.controller.getState().sealed).toBe(true);
    await t.clock.advance(6_000);
    expect(connection(t)).toBe("closed");

    // After it, a tray review goes to the web route, under the same id.
    const proposal = t.controller.getState().store?.getState().projections.proposals[0];
    if (!proposal) throw new Error("no card");
    const reopened = undoReview({
      proposal,
      entities: {},
      undoes: review.reviewId,
      input: "pointer",
      surface: "tray",
    });
    // With the route's `lastSeq`, as the socket's ack gave before the seal.
    await expect(sink.send(SESSION_ID, { reviews: [reopened], snoozes: [] })).resolves.toEqual({
      ok: true,
      seq: expect.any(Number),
    });
    const posted = t.routes.filter((route) => route.url.endsWith("/reviews"));
    expect(posted).toHaveLength(1);
    const body = posted[0]?.body as { reviews: { reviewId: string }[] } | undefined;
    expect(body?.reviews.map((posting) => posting.reviewId)).toEqual([reopened.reviewId]);
    t.controller.dispose();
  });

  it("stops waiting for the seal when the rep leaves the capture screen", async () => {
    const t = setup();
    await endedWithACard(t);
    t.controller.leaveScreen();
    await t.clock.advance(6_000);
    expect(connection(t)).toBe("closed");
    expect(t.controller.getState().sealed).toBe(false);
    t.controller.dispose();
  });

  it("gives up waiting at the seal's cap, 31 minutes after `end`", async () => {
    const t = setup();
    await endedWithACard(t);
    await t.clock.advance(30 * 60_000);
    expect(connection(t)).toBe("open");
    await t.clock.advance(70_000);
    expect(connection(t)).toBe("closed");
    t.controller.dispose();
  }, 120_000);
});

describe("CaptureController while the model provider limits requests", () => {
  /** A model call held at its rate limit until `release()`. */
  function limited(waitMs: number) {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return {
      release,
      beforeModel: async (call: { onRateLimit?: (ms: number | null) => void }) => {
        call.onRateLimit?.(waitMs);
        await gate;
        call.onRateLimit?.(null);
      },
    };
  }

  it("shows the wait, keeps the words and the turn, and clears it once the model answers", async () => {
    const model = limited(38_250);
    const t = setup({ beforeModel: model.beforeModel });
    const fake = createFakeVoice(SCENARIO);
    t.controller.start({ selection: null, fake });
    await settle(100);
    await t.clock.advance(200);
    await talk(t, fake.holdMs);
    expect(t.controller.getState().modelWait).toEqual({
      provider: SCENARIO.llm.provider,
      seconds: 39,
    });
    // SessionDO has the words already; only the turn's suggestions wait.
    const session = () => t.controller.getState().store?.getState();
    expect(session()?.projections.utterances.map((u) => u.text)).toEqual([
      "Met Dana Lee at Acme Corp",
    ]);
    expect(t.server.received.filter((m) => m.t === "turn_end")).toHaveLength(0);

    model.release();
    await settle(100);
    await t.clock.advance(300);
    expect(t.controller.getState().modelWait).toBeNull();
    expect(session()?.projections.proposals.map((p) => p.type)).toEqual(["contact"]);
    t.controller.dispose();
  });

  it("holds `end` until the waiting turn is in, and says so meanwhile", async () => {
    const model = limited(20_000);
    const t = setup({ beforeModel: model.beforeModel });
    const fake = createFakeVoice(SCENARIO);
    t.controller.start({ selection: null, fake });
    await settle(100);
    await t.clock.advance(200);
    await talk(t, fake.holdMs);
    const ending = t.controller.end();
    await settle(100);
    await t.clock.advance(16_000); // past the 15 s a model call used to get
    expect(t.controller.getState()).toMatchObject({ phase: "ending", modelWait: { seconds: 20 } });
    expect(t.server.received.some((m) => m.t === "end")).toBe(false);

    model.release();
    await settle(100);
    await t.clock.advance(1_000);
    await ending;
    expect(t.controller.getState()).toMatchObject({ phase: "ended", modelWait: null });
    const kinds = t.server.received.map((m) => m.t);
    expect(kinds.indexOf("turn_end")).toBeGreaterThan(-1);
    expect(kinds.indexOf("turn_end")).toBeLessThan(kinds.indexOf("end"));
    t.controller.dispose();
  });

  it("doesn't show a wait too short to read, or one a closed debrief leaves behind", async () => {
    const model = limited(400);
    const t = setup({ beforeModel: model.beforeModel });
    const fake = createFakeVoice(SCENARIO);
    t.controller.start({ selection: null, fake });
    await settle(100);
    await t.clock.advance(200);
    await talk(t, fake.holdMs);
    expect(t.controller.getState().modelWait).toBeNull();
    t.controller.dispose();
    model.release();
    await settle(50);
    expect(t.controller.getState().modelWait).toBeNull();
  });
});

describe("CaptureController before a session", () => {
  it("needs a speech-to-text key and a model key on this device", async () => {
    const t = setup({ keys: [] });
    t.controller.start({ selection: { stt: "deepgram-nova3:default", llm: "groq:default" } });
    await settle(100);
    await t.clock.advance(100);
    const state = t.controller.getState();
    expect(state.phase).toBe("setup");
    expect(state.problem).toEqual({ kind: "missing_key", missing: "both" });
    expect(t.micOpen()).toBe(false);
    expect(t.routes).toEqual([]);
  });

  it("says why the session route refused, and releases the microphone", async () => {
    const keys: StoredKeyMeta[] = [
      { provider: "deepgram", label: "default", last4: "abcd", addedAt: "2026-11-19T00:00:00Z" },
      { provider: "groq", label: "default", last4: "wxyz", addedAt: "2026-11-19T00:00:00Z" },
    ];
    const t = setup({ keys, revealed: "gsk_canary0123456789abcdefghijklmnop", sessionStatus: 429 });
    t.controller.start({ selection: { stt: "deepgram-nova3:default", llm: "groq:default" } });
    await settle(100);
    await t.clock.advance(100);
    expect(t.controller.getState().problem).toEqual({
      kind: "session",
      error: "too_many_requests",
      retryAfterSeconds: 120,
    });
    expect(t.controller.getState().phase).toBe("setup");
    expect(t.micOpen()).toBe(false);
    expect(t.routes.map((route) => route.url)).toEqual(["/api/sessions"]);
    expect(JSON.stringify(t.routes)).not.toContain("gsk_canary");
  });
});

describe("CaptureController with the second witness", () => {
  const KEYS: StoredKeyMeta[] = [
    { provider: "deepgram", label: "default", last4: "abcd", addedAt: "2026-11-19T00:00:00Z" },
    { provider: "anthropic", label: "default", last4: "efgh", addedAt: "2026-11-19T00:00:00Z" },
    { provider: "groq", label: "default", last4: "wxyz", addedAt: "2026-11-19T00:00:00Z" },
  ];
  const SELECTION = { stt: "deepgram-nova3:default", llm: "anthropic:default" };
  const KEY = "gsk_witnesscanary0123456789abcdefghijklmn";
  const realAdapter = () =>
    createFakeSttAdapter({
      script: { turns: [{ text: "Met Dana Lee at Acme Corp", startMs: 0, endMs: 1_200 }] },
      endpointingMs: 10 * 60_000,
    });

  async function startReal(t: ReturnType<typeof setup>) {
    t.controller.start({ selection: SELECTION });
    await settle(100);
    await t.clock.advance(200);
    expect(t.controller.getState().phase).toBe("live");
  }

  it("with the device's consent and a Groq key, runs the Groq witness on each turn's audio after its turn_end", async () => {
    const keyReads: (() => Promise<string | undefined>)[] = [];
    const runner = createFakeWitness({
      script: { turns: [{ text: "Met Dana Lee at Akme Corp", latencyMs: 640 }] },
    });
    const t = setup({
      keys: KEYS,
      revealed: KEY,
      adapter: realAdapter,
      witnessSetting: "groq",
      createWitness: (key) => {
        keyReads.push(key);
        return runner;
      },
    });
    await startReal(t);
    expect(t.controller.getState().witness).toEqual({ status: "on", source: "groq" });
    await talk(t, 1_800);
    // The microphone carries on after the release: the turn's 200 ms tail comes in.
    for (let done = 0; done < 320; done += 32) {
      t.capture.silence(32);
      await t.clock.advance(32);
    }
    await settle(100);
    // The witness's runner got the turn's audio, from the press on the session's clock.
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0]?.turnStartMs).toBe(0);
    expect(runner.calls[0]?.samples).toBeGreaterThanOrEqual(1_800 * 16);
    const types = t.server.received.map((m) => m.t);
    expect(types.indexOf("witness")).toBeGreaterThan(types.indexOf("turn_end"));
    const [witness] = t.server.received.filter((m) => m.t === "witness");
    expect(witness).toMatchObject({
      provider: "groq",
      model: "whisper-large-v3-turbo",
      outcome: "transcribed",
      latencyMs: 640,
      utterance: { text: "Met Dana Lee at Akme Corp", witness: "unbiased" },
    });
    expect(
      t.server.received.some((m) => m.t === "usage" && m.provider === "groq" && m.socketMs === 0),
    ).toBe(true);
    // The Groq key is read from the device per request. (This stub reveals one key for every
    // provider, so the same string is also this turn's LLM key: only turn_end may carry it.)
    expect(keyReads).toHaveLength(1);
    await expect(keyReads[0]?.()).resolves.toBe(KEY);
    for (const message of t.server.received) {
      if (message.t !== "turn_end") expect(JSON.stringify(message)).not.toContain(KEY);
    }
    t.controller.dispose();
  });

  it("says why there's no witness: off without consent, no_key when the Groq key is gone", async () => {
    const off = setup({ witnessSetting: null });
    off.controller.start({ selection: null, fake: createFakeVoice(SCENARIO) });
    await settle(100);
    await off.clock.advance(200);
    expect(off.controller.getState().witness).toEqual({ status: "off", source: "fake" });
    await talk(off, 1_600);
    expect(off.server.received.filter((m) => m.t === "witness")).toMatchObject([
      { outcome: "skipped", reason: "off" },
    ]);
    off.controller.dispose();

    const created: unknown[] = [];
    const noKey = setup({
      keys: KEYS.filter((key) => key.provider !== "groq"),
      revealed: KEY,
      adapter: realAdapter,
      witnessSetting: "groq",
      createWitness: (key) => {
        created.push(key);
        return createFakeWitness({ script: { turns: [] } });
      },
    });
    await startReal(noKey);
    expect(noKey.controller.getState().witness).toEqual({ status: "no_key", source: "groq" });
    await talk(noKey, 1_800);
    expect(noKey.server.received.filter((m) => m.t === "witness")).toMatchObject([
      { outcome: "skipped", reason: "no_key" },
    ]);
    expect(created).toEqual([]);
    noKey.controller.dispose();
  });

  it("holds `end` until the last turn's witness is in the outbox, so SessionDO takes it", async () => {
    let answer: () => void = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const t = setup({
      keys: KEYS,
      revealed: KEY,
      adapter: realAdapter,
      witnessSetting: "groq",
      createWitness: () =>
        createFakeWitness({
          script: { turns: [{ text: "Met Dana Lee at Acme Corp" }] },
          gate: () => answered,
        }),
    });
    await startReal(t);
    await talk(t, 1_800);
    const ending = t.controller.end();
    await settle(100);
    await t.clock.advance(1_000);
    expect(t.server.received.some((m) => m.t === "end")).toBe(false); // waiting on Groq
    answer();
    await settle(100);
    await t.clock.advance(1_000);
    await ending;
    const types = t.server.received.map((m) => m.t);
    expect(types.indexOf("witness")).toBeGreaterThan(-1);
    expect(types.indexOf("witness")).toBeLessThan(types.indexOf("end"));
    t.controller.dispose();
  });
});

describe("CaptureController with evidence clips (Phase 5 WP9)", () => {
  /** Clips as the browser wires them, recording what they were asked to do. */
  function clips(enabled: () => boolean = () => true) {
    const kept: Parameters<CaptureClips["keep"]>[0][] = [];
    let playing = false;
    let stops = 0;
    const sink: CaptureClips = {
      enabled,
      keep: (clip) => kept.push(clip),
      playing: () => playing,
      stop: () => {
        stops += 1;
        playing = false;
      },
    };
    return {
      sink,
      kept,
      setPlaying: (value: boolean) => {
        playing = value;
      },
      stops: () => stops,
    };
  }

  async function startFake(t: ReturnType<typeof setup>) {
    t.controller.start({ selection: null, fake: createFakeVoice(SCENARIO) });
    await settle(100);
    await t.clock.advance(200);
    expect(t.controller.getState().phase).toBe("live");
  }

  /** The microphone after a release: the turn's 200 ms tail comes in, then its audio. */
  async function tail(t: ReturnType<typeof setup>) {
    for (let done = 0; done < 320; done += 32) {
      t.capture.silence(32);
      await t.clock.advance(32);
    }
    await settle(100);
  }

  it("with clips on and no witness, records each turn and keeps its audio on the session's clock", async () => {
    const c = clips();
    const t = setup({ clips: c.sink });
    await startFake(t);
    expect(t.engines[0]?.turnAudio).toBe(true);
    await talk(t, 1_600);
    await tail(t);
    const [turnEnd] = t.server.received.filter((m) => m.t === "turn_end");
    expect(c.kept).toHaveLength(1);
    const [clip] = c.kept;
    expect(clip?.sessionId).toBe(SESSION_ID);
    expect(clip?.turnId).toBe((turnEnd as { turnId: string }).turnId);
    // From the press, on the session's clock, to the release plus its tail.
    expect(clip?.audio.startMs).toBe(0);
    expect(clip?.audio.pcm?.length).toBeGreaterThanOrEqual(1_600 * 16);
    expect(clip?.audio.durationMs).toBe(Math.round((clip?.audio.pcm?.length ?? 0) / 16));
    // The audio goes to the clip store only: no message to SessionDO carries it, nor a witness.
    expect(t.server.received.some((m) => m.t === "witness")).toBe(false);
    expect(t.routes.map((route) => route.url)).toEqual(["/api/sessions"]);
    t.controller.dispose();
  });

  it("with clips off, records nothing for them and keeps nothing", async () => {
    const c = clips(() => false);
    const t = setup({ clips: c.sink });
    await startFake(t);
    expect(t.engines[0]?.turnAudio).toBe(false);
    await talk(t, 1_600);
    await tail(t);
    expect(c.kept).toEqual([]);
    t.controller.dispose();
  });

  it("stops keeping at the next turn once clips are turned off mid-debrief", async () => {
    let on = true;
    const c = clips(() => on);
    const t = setup({ clips: c.sink });
    await startFake(t);
    await talk(t, 1_600);
    await tail(t);
    expect(c.kept).toHaveLength(1);
    on = false;
    await talk(t, 1_600);
    await tail(t);
    expect(c.kept).toHaveLength(1);
    t.controller.dispose();
  });

  it("keeps the witness's own rule: with the witness off and clips on, no audio goes to it", async () => {
    const c = clips();
    const t = setup({ clips: c.sink, witnessSetting: null });
    await startFake(t);
    expect(t.controller.getState().witness).toEqual({ status: "off", source: "fake" });
    await talk(t, 1_600);
    await tail(t);
    expect(c.kept).toHaveLength(1);
    expect(t.server.received.filter((m) => m.t === "witness")).toMatchObject([
      { outcome: "skipped", reason: "off" },
    ]);
    t.controller.dispose();
  });

  it("mutes a hands-free engine while a clip plays, and push-to-talk stops a clip", async () => {
    const c = clips();
    const handsFree = setup({ clips: c.sink });
    handsFree.controller.toggleHandsFree();
    await startFake(handsFree);
    const muted = handsFree.engines[0]?.isMuted;
    expect(muted?.()).toBe(false);
    c.setPlaying(true);
    expect(muted?.()).toBe(true);
    c.setPlaying(false);
    handsFree.controller.dispose();

    const ptt = setup({ clips: c.sink });
    await startFake(ptt);
    // Push-to-talk's gate is shut between presses: nothing to mute.
    expect(ptt.engines[0]?.isMuted).toBeUndefined();
    c.setPlaying(true);
    ptt.controller.press();
    expect(c.stops()).toBe(1);
    expect(ptt.controller.getState().pressed).toBe(true);
    ptt.controller.release();
    ptt.controller.dispose();
  });
});

describe("CaptureController when a hands-free debrief goes quiet (ADR 0062)", () => {
  const FINISHED: FakeScenario = {
    ...SCENARIO,
    turns: [{ text: "Met Dana Lee at Acme Corp." }, { text: "That's everything." }],
  };

  /** A hands-free debrief that has said the scenario's first `lines` lines. */
  async function handsFree(scenario: FakeScenario, lines: number) {
    const t = setup();
    t.controller.toggleHandsFree();
    t.controller.start({ selection: null, fake: createFakeVoice(scenario) });
    await settle(100);
    await t.clock.advance(200);
    // A line is 1.2 s and ends 1.3 s later; the next begins 3.5 s after it.
    for (let line = 0; line < lines; line++) await speak(t, line === 0 ? 2_600 : 4_700);
    await settle(100);
    expect(t.controller.getState().turnsSent).toBe(lines);
    return t;
  }
  const view = (t: ReturnType<typeof setup>) => {
    const { allDone, suspended, phase } = t.controller.getState();
    return { allDone, suspended, phase, mic: t.micOpen() };
  };

  it("asks as soon as the rep says that's everything, then stops listening, and never ends the debrief", async () => {
    const t = await handsFree(FINISHED, 2);
    expect(view(t)).toEqual({ allDone: "said", suspended: false, phase: "live", mic: true });
    await t.clock.advance(10_000);
    await settle(100);
    expect(view(t)).toEqual({ allDone: "said", suspended: true, phase: "live", mic: false });
    await t.clock.advance(10 * 60_000);
    await settle(100);
    expect(view(t)).toEqual({ allDone: "said", suspended: true, phase: "live", mic: false });
    expect(t.server.received.filter((m) => m.t === "end")).toHaveLength(0);
    t.controller.dispose();
  });

  it("asks when the rep is done with one of the session's companies, and listens for a minute more", async () => {
    const t = await handsFree({ ...FINISHED, turns: [{ text: "That's all from Acme." }] }, 1);
    expect(view(t)).toMatchObject({ allDone: "said", suspended: false });
    // The longest real break between lines: the next customer's first words must still be heard.
    await t.clock.advance(23_600);
    await settle(100);
    expect(view(t)).toMatchObject({ allDone: "said", suspended: false, mic: true });
    await t.clock.advance(36_400);
    await settle(100);
    expect(view(t)).toMatchObject({ allDone: "said", suspended: true, mic: false });
    t.controller.dispose();
    const other = await handsFree({ ...FINISHED, turns: [{ text: "That's it for legal." }] }, 1);
    expect(view(other).allDone).toBeNull();
    other.controller.dispose();
  });

  it("asks after half a minute of quiet, and stops listening after a minute", async () => {
    const t = await handsFree(FINISHED, 1);
    await t.clock.advance(26_000);
    expect(view(t)).toMatchObject({ allDone: null, suspended: false });
    await t.clock.advance(4_000);
    expect(view(t)).toMatchObject({ allDone: "quiet", suspended: false, mic: true });
    await t.clock.advance(30_000);
    await settle(100);
    expect(view(t)).toMatchObject({ allDone: "quiet", suspended: true, mic: false });
    t.controller.dispose();
  });

  it("listens again on Space, on the same session and its audio clock, and hears the next line", async () => {
    const t = await handsFree(FINISHED, 1);
    await t.clock.advance(61_000);
    await settle(100);
    expect(view(t)).toMatchObject({ allDone: "quiet", suspended: true });
    t.controller.press(); // what Space calls
    t.controller.release();
    await settle(100);
    await t.clock.advance(200);
    expect(view(t)).toEqual({ allDone: null, suspended: false, phase: "live", mic: true });
    expect(t.controller.getState()).toMatchObject({ mode: "hands_free", pressed: false });
    await speak(t, 2_600);
    await settle(100);
    const utterances = t.controller.getState().store?.getState().projections.utterances ?? [];
    expect(utterances.map((u) => u.text)).toEqual(FINISHED.turns.map((turn) => turn.text));
    expect(utterances[1]?.startMs).toBeGreaterThan(utterances[0]?.endMs ?? Infinity);
    expect(t.routes.filter((route) => route.url === "/api/sessions")).toHaveLength(1);
    t.controller.dispose();
  });

  it("drops the question when the rep says not yet, or talks on, and asks again after more quiet", async () => {
    const t = await handsFree(
      {
        ...FINISHED,
        turns: [{ text: "That's it." }, { text: "And Dana wants a deck by Friday." }],
      },
      1,
    );
    expect(view(t).allDone).toBe("said");
    t.controller.keepListening();
    expect(view(t)).toMatchObject({ allDone: null, suspended: false, mic: true });
    await t.clock.advance(1_000);
    await speak(t, 3_600); // into the next line
    expect(t.controller.getState().partial).not.toBeNull();
    expect(view(t).allDone).toBeNull();
    await speak(t, 1_200);
    await t.clock.advance(31_000);
    expect(view(t)).toMatchObject({ allDone: "quiet", suspended: false });
    t.controller.dispose();
  });

  it("takes the question away when words come after it", async () => {
    const t = await handsFree(
      {
        ...FINISHED,
        turns: [{ text: "That's it." }, { text: "And Dana wants a deck by Friday." }],
      },
      1,
    );
    expect(view(t).allDone).toBe("said");
    await speak(t, 3_000);
    expect(view(t)).toMatchObject({ allDone: null, suspended: false });
    t.controller.dispose();
  });

  it("stops listening when nothing is ever said, without asking first", async () => {
    const t = await handsFree(FINISHED, 0);
    await t.clock.advance(45_000);
    expect(view(t)).toMatchObject({ allDone: null, suspended: false });
    await t.clock.advance(16_000);
    await settle(100);
    expect(view(t)).toMatchObject({ allDone: "quiet", suspended: true, mic: false });
    t.controller.dispose();
  });

  it("goes on in push-to-talk when the rep switches after the pause, and ends when they say so", async () => {
    const t = await handsFree(FINISHED, 1);
    await t.clock.advance(61_000);
    await settle(100);
    t.controller.toggleHandsFree();
    await settle(100);
    await t.clock.advance(200);
    expect(t.controller.getState()).toMatchObject({
      mode: "push_to_talk",
      allDone: null,
      suspended: false,
      capture: { state: "armed" },
    });
    t.controller.dispose();
  });

  it("never asks in push-to-talk", async () => {
    const t = setup();
    const fake = createFakeVoice({ ...FINISHED, turns: [{ text: "That's everything." }] });
    t.controller.start({ selection: null, fake });
    await settle(100);
    await t.clock.advance(200);
    await talk(t, fake.holdMs);
    await t.clock.advance(5 * 60_000);
    expect(view(t)).toEqual({ allDone: null, suspended: false, phase: "live", mic: true });
    t.controller.dispose();
  });

  it("leaves a pause the rep's device made alone: that one asks nothing", async () => {
    const t = await handsFree(FINISHED, 2);
    t.controller.pauseCapture();
    await settle(100);
    expect(view(t)).toMatchObject({ allDone: null, suspended: true });
    await t.clock.advance(5 * 60_000);
    expect(view(t)).toMatchObject({ allDone: null, suspended: true });
    t.controller.dispose();
  });
});

describe("CaptureController's spoken corrections (Phase 5 WP13)", () => {
  async function liveWithCard(t: ReturnType<typeof setup>) {
    const fake = createFakeVoice(SCENARIO);
    t.controller.start({ selection: null, fake });
    await settle(100);
    await t.clock.advance(200);
    await talk(t, fake.holdMs);
    const [card] = t.controller.getState().store?.getState().projections.proposals ?? [];
    if (!card) throw new Error("the first line made no card");
    return { fake, card };
  }

  it("arms the next push-to-talk turn as a card's correction: it goes out as `correct`, not as a turn to extract", async () => {
    const t = setup();
    const { fake, card } = await liveWithCard(t);
    expect(canSpeakCorrections(t.controller.getState())).toBe(true);

    const outcome = t.controller.spokenCorrections.start({
      proposalId: card.proposalId,
      field: "name",
      questionId: null,
    });
    expect(t.controller.getState().pressed).toBe(true);
    // A second microphone can't arm while one listens.
    expect(
      await t.controller.spokenCorrections.start({
        proposalId: card.proposalId,
        field: "name",
        questionId: null,
      }),
    ).toEqual({ ok: false, code: "unavailable" });
    await speak(t, fake.holdMs);
    t.controller.spokenCorrections.finish();
    await t.clock.advance(1_500);
    await settle(100);
    await t.clock.advance(300);
    expect(await outcome).toEqual({ ok: true });

    // The turn's words went out as utterances, then `correct` under the same turn, and no turn_end.
    const corrections = t.server.received.filter((m) => m.t === "correct");
    expect(corrections).toHaveLength(1);
    const [correct] = corrections as { turnId: string; proposalId: string; field: string }[];
    expect(correct).toMatchObject({ proposalId: card.proposalId, field: "name" });
    expect(correct).not.toHaveProperty("typed");
    const utterances = t.server.received.filter(
      (m) => m.t === "utterance" && (m as { turnId: string }).turnId === correct?.turnId,
    );
    expect(utterances.length).toBeGreaterThan(0);
    expect(
      t.server.received.filter(
        (m) => m.t === "turn_end" && (m as { turnId: string }).turnId === correct?.turnId,
      ),
    ).toEqual([]);
    // The superseding card arrived from the session's events, and the original is superseded.
    const proposals = t.controller.getState().store?.getState().projections.proposals ?? [];
    expect(proposals.map((p) => [p.status, p.supersedes])).toEqual([
      ["superseded", null],
      ["proposed", card.proposalId],
    ]);

    // The next press is an ordinary turn again.
    await talk(t, fake.holdMs);
    expect(t.server.received.filter((m) => m.t === "correct")).toHaveLength(1);
    expect(t.server.received.filter((m) => m.t === "turn_end")).toHaveLength(2);
    t.controller.dispose();
  });

  it("won't arm while the last turn is still being read: that turn would become the correction", async () => {
    const t = setup();
    const { fake, card } = await liveWithCard(t);

    // An ordinary turn, released and waiting on its finals.
    t.controller.press();
    await speak(t, fake.holdMs);
    t.controller.release();
    expect(t.controller.getState().capture.state).toBe("finalizing");
    expect(
      await t.controller.spokenCorrections.start({
        proposalId: card.proposalId,
        field: "name",
        questionId: null,
      }),
    ).toEqual({ ok: false, code: "busy" });
    expect(t.controller.getState().pressed).toBe(false);

    // That turn ends as an ordinary turn, and nothing went out as a correction.
    await t.clock.advance(1_500);
    await settle(100);
    await t.clock.advance(300);
    expect(t.server.received.filter((m) => m.t === "turn_end")).toHaveLength(2);
    expect(t.server.received.filter((m) => m.t === "correct")).toEqual([]);

    // Once it's read, the microphone arms the next turn as before.
    const outcome = t.controller.spokenCorrections.start({
      proposalId: card.proposalId,
      field: "name",
      questionId: null,
    });
    expect(t.controller.getState().pressed).toBe(true);
    await speak(t, fake.holdMs);
    t.controller.spokenCorrections.finish();
    await t.clock.advance(1_500);
    await settle(100);
    await t.clock.advance(300);
    expect(await outcome).toEqual({ ok: true });
    expect(t.server.received.filter((m) => m.t === "correct")).toHaveLength(1);
    expect(t.server.received.filter((m) => m.t === "turn_end")).toHaveLength(2);
    t.controller.dispose();
  });

  it("says what SessionDO couldn't read, and offers no microphone in hands-free", async () => {
    const t = setup({ correct: () => "unreadable" });
    const { fake, card } = await liveWithCard(t);
    const outcome = t.controller.spokenCorrections.start({
      proposalId: card.proposalId,
      field: "name",
      questionId: null,
    });
    await speak(t, fake.holdMs);
    t.controller.spokenCorrections.finish();
    await t.clock.advance(1_500);
    await settle(100);
    await t.clock.advance(300);
    expect(await outcome).toEqual({ ok: false, code: "unreadable" });

    t.controller.toggleHandsFree();
    expect(canSpeakCorrections(t.controller.getState())).toBe(false);
    expect(
      await t.controller.spokenCorrections.start({
        proposalId: card.proposalId,
        field: "name",
        questionId: null,
      }),
    ).toEqual({ ok: false, code: "unavailable" });
    t.controller.dispose();
  });

  it("gives the card its answer when the screen goes before the turn is read", async () => {
    const t = setup();
    const { card } = await liveWithCard(t);
    const outcome = t.controller.spokenCorrections.start({
      proposalId: card.proposalId,
      field: "name",
      questionId: null,
    });
    t.controller.dispose();
    expect(await outcome).toEqual({ ok: false, code: "unavailable" });
  });
});

describe("CaptureController and the way the rep talks (ADR 0065)", () => {
  /** A device that remembers, as the browser's storage does. */
  function device(kept: "push_to_talk" | "hands_free" | null = null) {
    const saved = { mode: kept };
    return {
      saved,
      talkMode: {
        read: () => saved.mode,
        save: (mode: "push_to_talk" | "hands_free") => {
          saved.mode = mode;
        },
      },
    };
  }

  it("starts a first visit in push-to-talk, and saves nothing until the rep chooses", () => {
    const { saved, talkMode } = device();
    const t = setup({ talkMode });
    t.controller.mount();
    expect(t.controller.getState().mode).toBe("push_to_talk");
    expect(saved.mode).toBeNull();
    t.controller.dispose();
  });

  it("starts the next debrief the way the last one ended, and remembers a change made before Start", async () => {
    const { saved, talkMode } = device();
    const first = setup({ talkMode });
    first.controller.mount();
    first.controller.start({ selection: null, fake: createFakeVoice(SCENARIO) });
    await settle(100);
    await first.clock.advance(200);
    first.controller.toggleHandsFree();
    await settle(100);
    await first.clock.advance(200);
    expect(saved.mode).toBe("hands_free");
    first.controller.dispose();

    const next = setup({ talkMode });
    next.controller.mount();
    expect(next.controller.getState().mode).toBe("hands_free");
    next.controller.start({ selection: null, fake: createFakeVoice(SCENARIO) });
    await settle(100);
    await next.clock.advance(200);
    expect(next.engines.map((engine) => engine.mode)).toEqual(["hands_free"]);
    next.controller.setTalkMode("push_to_talk"); // only before Start: during a debrief, H switches
    expect(next.controller.getState().mode).toBe("hands_free");
    next.controller.dispose();

    const last = setup({ talkMode });
    last.controller.mount();
    last.controller.setTalkMode("push_to_talk");
    expect(last.controller.getState().mode).toBe("push_to_talk");
    expect(saved.mode).toBe("push_to_talk");
    last.controller.dispose();
  });

  it("tries a provider that gave up again, on Try again or on H, and says it hears once it does", async () => {
    let refuse = 5;
    const t = setup();
    const fake = createFakeVoice(SCENARIO);
    t.controller.toggleHandsFree();
    t.controller.start({
      selection: null,
      fake: {
        ...fake,
        createAdapter: (from) => {
          const adapter = fake.createAdapter(from);
          return {
            ...adapter,
            connect: async (options) => {
              if (refuse > 0) {
                refuse -= 1;
                throw new SttConnectError("connection_failed", "refused", { retryable: true });
              }
              return adapter.connect(options);
            },
          };
        },
      },
    });
    // Long enough to give up, and short of the 20 s of quiet after which hands-free sleeps.
    const failed = async () => {
      await settle(100);
      await t.clock.advance(8_000);
      await settle(100);
    };
    await failed();
    expect(listeningOf(t.controller.getState())).toBe("unreachable");
    refuse = 5;
    t.controller.retryProvider();
    await failed();
    expect(refuse).toBe(0); // it tried at once, with no one talking
    expect(listeningOf(t.controller.getState())).toBe("unreachable");
    t.controller.toggleHandsFree();
    expect(listeningOf(t.controller.getState())).toBe("starting");
    await settle(100);
    await t.clock.advance(200);
    expect(listeningOf(t.controller.getState())).toBe("ready");
    expect(t.controller.getState().capture.context.error).toBeNull();
    t.controller.dispose();
  });

  it("doesn't say it listens while H replaces the engine", async () => {
    const t = setup();
    t.controller.start({ selection: null, fake: createFakeVoice(SCENARIO) });
    await settle(100);
    await t.clock.advance(200);
    t.controller.toggleHandsFree();
    expect(t.controller.getState()).toMatchObject({ mode: "hands_free", switching: true });
    expect(listeningOf(t.controller.getState())).toBe("starting");
    await settle(100);
    await t.clock.advance(200);
    expect(t.controller.getState().switching).toBe(false);
    expect(listeningOf(t.controller.getState())).toBe("ready");
    // Ended in the middle of a switch: nothing is left saying it's still switching.
    t.controller.toggleHandsFree();
    const ended = t.controller.end();
    await settle(100);
    await t.clock.advance(10_000);
    await ended;
    expect(t.controller.getState().switching).toBe(false);
    expect(listeningOf(t.controller.getState())).toBe("off");
    t.controller.dispose();
  });
});
