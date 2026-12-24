// The capture screen's controller (spec WP9): it runs one debrief at a time and outlives the
// /capture page, so the docked mini-session keeps going while the rep browses. Framework-free:
// React reads it through `subscribe` and `getState` (useSyncExternalStore), and tests drive it
// with WP8's fakes.
//
// One debrief, in order (spec WP9 "Wiring"):
// 1. The Start click makes the AudioContext (it must happen inside the gesture), asks for the
//    microphone, and `POST /api/sessions` at once.
// 2. `createSessionClient` with the route's ticket, then `sendStart` with the providers, the
//    start time, the route's entities, and the rep's time zone.
// 3. The browser opens the speech provider socket, calls the selected LLM directly and
// sends the session a transcript-bound draft. SessionDO verifies evidence and prices usage.

import { type DeviceCall, deviceModelCall, recapProposals } from "@earshot/agent/browser";
import type { HeldContacts } from "@earshot/agent/held";
import { withRecentLinks } from "@earshot/agent/link-context";
import {
  DEVICE_CALL_LIMITS,
  type EntityRef,
  type LlmProvider,
  type RecapLensId,
  type RecapRequest,
  type SessionProviders,
  type UtteranceFinalV2,
  uuidv7,
} from "@earshot/core";
import type { ProviderId, StoredKeyMeta } from "@earshot/keys";
import { saysDone } from "@earshot/understanding/closing";
import { buildLinkIndex, type LinkIndex } from "@earshot/understanding/link";
import {
  type CaptureMode,
  type DebriefEngine,
  type DebriefEngineOptions,
  type EngineState,
  isVoiceError,
  type Microphone,
  type SttAdapter,
  type TempCredential,
  type VoiceEngine,
  VoiceError,
  type VoiceEvent,
  type VoiceEventOf,
  WITNESS_MODEL,
  WITNESS_PROVIDER,
  type WitnessRunner,
} from "@earshot/voice";
import type { ClipInput } from "@earshot/voice/evidence";
import {
  type Capture,
  type CaptureEvent,
  type ConnectionState,
  captureTransition,
  initialCapture,
  initialSilentResponse,
  isAudioOutputSafe,
  type SilentResponse,
  type SilentResponseEvent,
  silentResponseTransition,
} from "@earshot/voice/machines";
import {
  type ArmedCorrection,
  connectEngine,
  createReviewRoute,
  createTicketFetcher,
  type SessionClient,
  type SessionClientOptions,
  type SessionState,
  SessionStore,
  SessionWitness,
  type WitnessSetup,
} from "@earshot/voice/session";
import {
  type CorrectionOutcome,
  type CorrectionWriter,
  correctionRoute,
  failureOf,
  type SpokenCorrections,
  type SpokenRequest,
} from "../inbox/corrections";
import type { ReviewWriter } from "../inbox/sinks";
import type { CreateSessionResponse, VoiceRouteError } from "../voice/types";
import type { CaptureAccount } from "./accounts";
import type { ActivityKind, ActivityRow } from "./activity";
import { type AllDoneReason, QuietWatch } from "./all-done";
import { createSession, mintCredential } from "./api";
import type { SpokenConfirmations } from "./audio-out";
import { turnOutcomeText, VOICE_ERROR_COPY } from "./copy";
import type { FakeLineStart, FakeVoice } from "./fake";
import type { DeviceKeySource } from "./keys";
import { LevelMeter } from "./levels";
import { TurnMarksRecorder } from "./marks";
import { type ProviderSelection, providerChoices, type SttOption } from "./providers";
import { DEFAULT_TALK_MODE } from "./talk-mode";
import { type WitnessSetting, witnessStatus } from "./witness";

export type CapturePhase = "setup" | "starting" | "live" | "ending" | "ended";

export type KeysView =
  | { readonly status: "loading" }
  | { readonly status: "unavailable" }
  | { readonly status: "ready"; readonly keys: readonly StoredKeyMeta[] };

/** Why a debrief couldn't start. */
export type StartProblem =
  /** The device lacks a key for the speech-to-text provider or the LLM picked (or any). */
  | { readonly kind: "missing_key"; readonly missing: "stt" | "llm" | "both" }
  /** This browser can't store keys (no IndexedDB, as in some private windows). */
  | { readonly kind: "keys_unavailable" }
  | { readonly kind: "offline" }
  /** `POST /api/sessions` refused, or couldn't be reached. */
  | {
      readonly kind: "session";
      readonly error: VoiceRouteError | "network";
      readonly retryAfterSeconds?: number;
    };

/** The session's second witness, for the screen: what runs, and on what. */
export interface WitnessView {
  readonly status: "on" | "off" | "no_key";
  /** `groq` on the device's key, or the development-only scripted fake. */
  readonly source: "groq" | "fake";
}

/** A model call held up by its provider's rate limit. */
export interface ModelWait {
  readonly provider: LlmProvider;
  /** How long the wait is, in whole seconds from when it began. */
  readonly seconds: number;
}

export interface CaptureUiState {
  readonly phase: CapturePhase;
  readonly keys: KeysView;
  readonly problem: StartProblem | null;
  /** WP8's capture machine: idle, asking for the mic, armed, recording, finalizing, errors. */
  readonly capture: Capture;
  /** How the rep talks, or will in the next debrief: the last way used on this device. */
  readonly mode: CaptureMode;
  /** `H` is replacing the engine: nothing is heard until the next one runs. */
  readonly switching: boolean;
  readonly pressed: boolean;
  /** The live partial transcript: on screen only, never sent anywhere. */
  readonly partial: string | null;
  /** Live updates paused (`P`): the screen shows `frozen` until they resume. */
  readonly paused: boolean;
  readonly frozen: SessionState | null;
  /** Capture stopped without ending the session: a pause, a hidden iOS page, or navigation. */
  readonly suspended: boolean;
  /**
   * Hands-free, and the debrief looks finished (ADR 0062): the rep said so, or it has been quiet.
   * With `suspended`, listening paused because of it. Only the rep ends the debrief.
   */
  readonly allDone: AllDoneReason | null;
  readonly online: boolean;
  readonly speak: { readonly available: boolean; readonly enabled: boolean };
  /** The screen's own feed rows: voice errors, connection changes, waits. */
  readonly activity: readonly ActivityRow[];
  readonly store: SessionStore | null;
  readonly sessionId: string | null;
  readonly entities: readonly EntityRef[];
  /** The account the debrief was started with, for the screen; null when none was chosen. */
  readonly account: CaptureAccount | null;
  /** The session's open account, one of `entities`: what its cards are matched against first. */
  readonly focusEntityId: string | null;
  readonly providers: SessionProviders | null;
  /** Turns sent so far (each `turn_end`). */
  readonly turnsSent: number;
  /** The second witness of the session running; null before one starts, or with none set up. */
  readonly witness: WitnessView | null;
  /** Development fake mode: how long to hold, and the line the next press says. */
  readonly fake: { readonly holdMs: number; readonly nextLine: string | null } | null;
  /**
   * The tray's writer: the session client, whose reviews and corrections (WP13) go over the socket
   * until the seal and to the web routes after it, under the same ids. Null before a session opens.
   */
  readonly reviews: (ReviewWriter & CorrectionWriter) | null;
  /** SessionDO sealed the session: the inbox has it from here on (the tray hands over). */
  readonly sealed: boolean;
  /** The model provider is limiting requests: a turn or the recap waits here, then carries on. */
  readonly modelWait: ModelWait | null;
}

/**
 * A voice engine that says which mode it runs in, for its turns' marks, and where its audio clock
 * ended, so that its replacement can carry the clock on.
 */
export type CaptureEngine = VoiceEngine & Pick<DebriefEngine, "audioClockMs" | "mode" | "retry">;

/** Evidence clips on this device (Phase 5 WP9): where each turn's audio is kept, and the player. */
export interface CaptureClips {
  /** Whether this device keeps clips (Settings → Capture): read per engine, and per turn. */
  enabled(): boolean;
  /** One turn's audio, to keep on this device for 24 hours. Fire and forget: it never throws. */
  keep(clip: ClipInput): void;
  /** Whether a clip is playing on this page. */
  playing(): boolean;
  /** Stops the clip playing on this page, if any. */
  stop(): void;
}

/** Everything the controller touches outside itself, so tests can swap any of it. */
export interface CaptureDeps {
  readonly modelCall?: typeof deviceModelCall;
  readonly fetch: typeof fetch;
  readonly keys: DeviceKeySource;
  readonly openMicrophone: () => Promise<Microphone>;
  /** Called inside the click or key press that starts capture, so the context may start. */
  readonly createAudioContext: () => AudioContext | undefined;
  readonly createEngine: (options: DebriefEngineOptions) => CaptureEngine;
  readonly createClient: (options: SessionClientOptions) => SessionClient;
  readonly createAdapter: (option: SttOption) => SttAdapter;
  /** The page's monotonic clock (`performance.now()`), for marks and feed rows. */
  readonly clock: () => number;
  readonly now: () => Date;
  readonly timeZone: () => string;
  readonly online: () => boolean;
  readonly ios: boolean;
  readonly speech: SpokenConfirmations;
  readonly chime: () => void;
  readonly timers?: {
    setTimeout(callback: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
  /**
   * The device's second-witness answer (Settings → Capture): Groq Whisper, off, or not asked yet.
   * Without it, sessions run no witness and send no `witness` messages at all.
   */
  readonly witnessSetting?: () => WitnessSetting | null;
  /** The Groq witness, on a key read from the device for each request. */
  readonly createWitness?: (key: () => Promise<string | undefined>) => WitnessRunner;
  /** How long `end` waits for the last turn's witness to reach the outbox (target 12 s). */
  readonly witnessEndWaitMs?: number;
  /** Evidence clips (Phase 5 WP9). Without it, no turn's audio is kept past its witness. */
  readonly clips?: CaptureClips;
  /**
   * The device's recap lens (Settings → Capture; Phase 5 WP10), read as each debrief ends and sent
   * with `end`. Without it, the recap has no lens.
   */
  readonly recapLens?: () => RecapLensId | null;
  /**
   * The last way the rep talked on this device (ADR 0065), read as the page mounts and saved as it
   * changes. Without it, or before a first choice, debriefs start in push-to-talk.
   */
  readonly talkMode?: {
    read(): CaptureMode | null;
    save(mode: CaptureMode): void;
  };
  /** Extra SessionClient options; tests pass WP8's fake socket and clock. */
  readonly clientOptions?: Partial<SessionClientOptions>;
  /** Extra engine options; tests pass a scripted capture source and clock. */
  readonly engineOptions?: Partial<DebriefEngineOptions>;
}

export interface StartInput {
  /** The device keys picked, or null in fake mode. */
  readonly selection: ProviderSelection | null;
  /** Development only: run on the fake adapter and the e2e Worker's cassettes. */
  readonly fake?: FakeVoice | null;
  /** The account the call was with, when the rep said. */
  readonly account?: CaptureAccount | null;
}

/** How one session runs: its providers, its adapter, its credentials, and its `start`. */
interface SessionPlan {
  readonly providers: SessionProviders;
  readonly llm: { readonly provider: LlmProvider; readonly model: string };
  readonly getModelKey: () => Promise<string | undefined>;
  readonly createAdapter: (from: FakeLineStart) => SttAdapter;
  readonly getCredential: (sessionId: string) => (signal: AbortSignal) => Promise<TempCredential>;
  readonly keyterms: (created: CreateSessionResponse) => readonly string[];
  readonly start: (created: CreateSessionResponse) => {
    readonly entities: readonly EntityRef[];
    readonly startedAt: string;
    readonly timeZone: string;
    /** The account open in Earshot, one of `entities`, or null. */
    readonly focusEntityId: string | null;
    /** The workspace's approval policy, signed for this session (Phase 5 WP11), or null. */
    readonly policy: CreateSessionResponse["policy"];
  };
  readonly fake: FakeVoice | null;
  /**
   * Fake mode only: the open account each turn's prompt names, the one the cassettes were recorded
   * with, whichever the rep chose. Absent, the prompt names `start`'s.
   */
  readonly promptAccount?: string | null;
  /** The second witness this session runs, or why it runs none; null: no witness messages. */
  readonly witness: { readonly setup: WitnessSetup; readonly view: WitnessView } | null;
}

interface LiveSession {
  readonly sessionId: string;
  readonly store: SessionStore;
  readonly client: SessionClient;
  readonly plan: SessionPlan;
  readonly keyterms: readonly string[];
  readonly marks: TurnMarksRecorder;
  /** The session's second witness, shared by every engine it runs. */
  readonly witness: SessionWitness | null;
  /**
   * The session's latest engine. The one that replaces it (after `H`, a resume, or a microphone
   * retry) starts its audio clock where this one's ended, so utterance times never repeat.
   */
  engine: CaptureEngine | null;
  unsubscribe: () => void;
  /** The context used to start the session and construct device prompts. */
  readonly begin: ReturnType<SessionPlan["start"]>;
  /** What the CRM holds on the session's contacts, as fingerprints; null when it isn't known. */
  readonly held: HeldContacts | null;
  /** The session's records, indexed on the first turn that needs them. */
  index: LinkIndex | null;
  readonly modelAbort: AbortController;
  readonly modelFetch: { turn: typeof fetch; recap: typeof fetch };
  modelQueue: Promise<void>;
  readonly openedAt: number;
  callStarts: number[];
  /** Events already looked at. */
  seen: number;
  connection: ConnectionState;
  everOpen: boolean;
  silent: SilentResponse;
  silentTimer: unknown;
  stopTimer: unknown;
}

/**
 * What a turn's cards are checked against, so none is made for what the CRM already holds
 * (ADR-0071): the fingerprints, the records, and the session's cards so far, whose links are the
 * edge's `link_recent` as closely as this device can tell. Nothing when the CRM's side is unknown.
 */
function knownContacts(live: LiveSession): Pick<DeviceCall & { turnId: string }, "known"> {
  if (live.held === null) return {};
  live.index ??= buildLinkIndex(live.begin.entities);
  const earlier = live.store.getState().projections.proposals;
  const recent = withRecentLinks([], earlier);
  const session = { index: live.index, focusEntityId: live.begin.focusEntityId, recent };
  return { known: { held: live.held, session, earlier } };
}

/** After `end` is acknowledged, late events (the last turn's LLM usage) still arrive this long. */
const LATE_EVENTS_MS = 5_000;
/**
 * The longest an ended session's client waits for the seal: SessionDO seals at most 30 minutes
 * after `end` (`SEAL_TIMING`, target), and a minute more covers the flush and a late socket.
 */
const SEAL_WAIT_MAX_MS = 31 * 60_000;
/** How long an ended session keeps trying to deliver what's still unacknowledged. */
const MAX_DELIVERY_WAIT_MS = 60_000;
const END_ACK_TIMEOUT_MS = 6_000;
/** The last turn's witness: one Groq attempt and its timeout, and a little more. */
const WITNESS_END_WAIT_MS = 12_000;
const MAX_LOCAL_ROWS = 100;

const CAPTURE_RUNNING: ReadonlySet<Capture["state"]> = new Set([
  "armed",
  "recording",
  "finalizing",
  "reconnecting",
  "provider_unavailable",
]);

/**
 * How long a spoken correction waits for its turn to be read (WP13): the rep's words and SessionDO's
 * answer. Past it the card says it couldn't send, and drops what's still armed.
 */
const SPOKEN_CORRECTION_WAIT_MS = 120_000;

/**
 * Whether a card's microphone can take a spoken correction now (WP13): a live session capturing in
 * push-to-talk, not paused or sealed, and no turn being said. Hands-free has no press to arm.
 */
export function canSpeakCorrections(state: CaptureUiState): boolean {
  return (
    state.phase === "live" &&
    state.mode === "push_to_talk" &&
    !state.suspended &&
    !state.sealed &&
    CAPTURE_RUNNING.has(state.capture.state)
  );
}

function sameCapture(a: Capture, b: Capture): boolean {
  return (
    a.state === b.state &&
    a.context.error === b.context.error &&
    a.context.notice === b.context.notice
  );
}

export class CaptureController {
  readonly levels = new LevelMeter();
  readonly #deps: CaptureDeps;
  readonly #listeners = new Set<() => void>();
  readonly #timers: NonNullable<CaptureDeps["timers"]>;
  #state: CaptureUiState;
  #generation = 0;
  #live: LiveSession | null = null;
  #sessionReady: Promise<LiveSession | null> = Promise.resolve(null);
  #engine: CaptureEngine | null = null;
  #engineState: EngineState = "idle";
  #detachEngine: (() => void) | null = null;
  #detachBridge: (() => void) | null = null;
  #mic: Microphone | null = null;
  #releasing: Promise<void> = Promise.resolve();
  #rowCount = 0;
  /** Hands-free: how long it has been quiet. Runs only while an engine listens. */
  readonly #quiet: QuietWatch;
  /** The turn in progress's words so far, to tell when the rep says they're done. */
  #saying: { readonly turnId: string; readonly text: string } | null = null;
  /** A card's spoken correction (WP13), armed until the next turn ends and the bridge takes it. */
  #armed: {
    readonly correction: ArmedCorrection;
    readonly settle: (outcome: CorrectionOutcome) => void;
  } | null = null;

  /**
   * Corrections by voice from the tray's cards (Phase 5 WP13; ADR-0038): `start` arms the next turn
   * as the correction and presses push-to-talk, `finish` releases it, and the turn's words go to
   * SessionDO as `correct`, not as a turn to extract. Only while `canSpeakCorrections`.
   */
  readonly spokenCorrections: SpokenCorrections = {
    start: (request) => this.#speakCorrection(request),
    finish: () => this.release(),
  };

  constructor(deps: CaptureDeps) {
    this.#deps = deps;
    this.#timers = deps.timers ?? {
      setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
      clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
    };
    this.#quiet = new QuietWatch({
      now: deps.clock,
      timers: this.#timers,
      speaking: () => this.#engineState === "recording",
      onAsk: (reason) => {
        // Quiet from the start: there's nothing to be done with yet.
        if (reason === "said" || this.#state.turnsSent > 0) this.#update({ allDone: reason });
      },
      onPause: (reason) => {
        void this.#suspendCapture();
        this.#update({ allDone: reason });
        this.#log("action", "Listening paused.");
      },
    });
    this.#state = {
      phase: "setup",
      keys: { status: "loading" },
      problem: null,
      capture: initialCapture,
      mode: DEFAULT_TALK_MODE,
      switching: false,
      pressed: false,
      partial: null,
      paused: false,
      frozen: null,
      suspended: false,
      allDone: null,
      online: true,
      // Known once mounted: server rendering has no speech synthesis, and hydration must match.
      speak: { available: false, enabled: false },
      activity: [],
      store: null,
      sessionId: null,
      entities: [],
      account: null,
      focusEntityId: null,
      providers: null,
      turnsSent: 0,
      fake: null,
      witness: null,
      reviews: null,
      sealed: false,
      modelWait: null,
    };
  }

  // ─── React's view ──────────────────────────────────────────────────────────────────────────

  readonly getState = (): CaptureUiState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  #update(patch: Partial<CaptureUiState>): void {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) {
      try {
        listener();
      } catch {
        // A subscriber's bug mustn't stop capture.
      }
    }
  }

  #log(kind: ActivityKind, text: string): void {
    const row: ActivityRow = {
      id: `local-${++this.#rowCount}`,
      kind,
      text,
      at: this.#deps.clock(),
    };
    this.#update({ activity: [...this.#state.activity, row].slice(-MAX_LOCAL_ROWS) });
  }

  // ─── Setup ─────────────────────────────────────────────────────────────────────────────────

  /** Reads the device's key list for the pickers. Metadata only. */
  async loadKeys(): Promise<void> {
    try {
      const keys = await this.#deps.keys.list();
      this.#update({ keys: { status: "ready", keys } });
    } catch {
      this.#update({ keys: { status: "unavailable" } });
    }
  }

  /** The page mounted: read what only the browser knows. */
  mount(): void {
    const mode = this.#live ? null : this.#deps.talkMode?.read();
    this.#update({
      ...(mode ? { mode } : {}),
      online: this.#deps.online(),
      speak: { available: this.#deps.speech.available, enabled: this.#deps.speech.enabled },
    });
  }

  setOnline(online: boolean): void {
    if (online !== this.#state.online) this.#update({ online });
  }

  setSpokenConfirmations(enabled: boolean): void {
    this.#deps.speech.setEnabled(enabled);
    this.#update({
      speak: { available: this.#deps.speech.available, enabled: this.#deps.speech.enabled },
    });
  }

  /** How the next debrief listens, chosen before it starts. During one, `toggleHandsFree` switches. */
  setTalkMode(mode: CaptureMode): void {
    if (this.#state.phase !== "setup" && this.#state.phase !== "ended") return;
    this.#talkMode(mode);
  }

  /** Every change of mode comes through here, so the device remembers the last one. */
  #talkMode(mode: CaptureMode): void {
    this.#deps.talkMode?.save(mode);
    this.#update({ mode });
  }

  /**
   * Starts a debrief. Call it from the click (or key press) itself: the AudioContext is made
   * here, synchronously, while the gesture's activation lasts.
   */
  start(input: StartInput): void {
    if (this.#state.phase !== "setup" && this.#state.phase !== "ended") return;
    this.#teardownSession();
    const generation = ++this.#generation;
    const audioContext = this.#deps.createAudioContext();
    this.#update({
      phase: "starting",
      problem: null,
      capture: initialCapture,
      pressed: false,
      partial: null,
      paused: false,
      frozen: null,
      suspended: false,
      allDone: null,
      activity: [],
      store: null,
      sessionId: null,
      entities: [],
      account: input.account ?? null,
      focusEntityId: null,
      providers: null,
      turnsSent: 0,
      fake: input.fake
        ? { holdMs: input.fake.holdMs, nextLine: input.fake.scenario.turns[0]?.text ?? null }
        : null,
      witness: null,
      reviews: null,
      sealed: false,
    });
    this.#sessionReady = this.#openSession(generation, input);
    void this.#arm(generation, audioContext);
  }

  async #plan(input: StartInput): Promise<SessionPlan | StartProblem> {
    const { fake } = input;
    if (fake) {
      const { scenario } = fake;
      const recorded = scenario.focusEntityId ?? null;
      const nameOf = (id: string | null) =>
        scenario.entities.find((entity) => entity.id === id)?.name ?? null;
      // The scenario's records carry ids of their own: the chosen account is the one of its name.
      const chosen = input.account
        ? scenario.entities.find(
            (entity) => entity.kind === "company" && entity.name === input.account?.name,
          )
        : undefined;
      return {
        providers: fake.providers,
        llm: scenario.llm,
        getModelKey: async () => fake.turnKey,
        createAdapter: (from) => fake.createAdapter(from),
        getCredential: () => async () => fake.credential(),
        keyterms: () => scenario.entities.map((entity) => entity.name),
        // The cassettes were recorded with these, so each turn's request matches its recording.
        // The policy isn't part of a turn's request: it's the session's own, signed for it.
        start: (created) => ({
          entities: scenario.entities,
          startedAt: scenario.startedAt,
          timeZone: scenario.timeZone,
          focusEntityId: input.account ? (chosen?.id ?? null) : recorded,
          policy: created.policy ?? null,
        }),
        fake,
        promptAccount: nameOf(recorded),
        witness: this.#fakeWitness(fake),
      };
    }

    let keys: readonly StoredKeyMeta[];
    try {
      keys = await this.#deps.keys.list();
    } catch {
      return { kind: "keys_unavailable" };
    }
    this.#update({ keys: { status: "ready", keys } });
    const choices = providerChoices(keys);
    const stt = choices.stt.find((choice) => choice.value === input.selection?.stt);
    const llm = choices.llm.find((choice) => choice.value === input.selection?.llm);
    if (!stt || !llm) {
      return { kind: "missing_key", missing: stt ? "llm" : llm ? "stt" : "both" };
    }
    let turnKey: string | undefined;
    try {
      turnKey = await this.#deps.keys.reveal(llm.option.keyProvider, llm.keyLabel);
    } catch {
      return { kind: "keys_unavailable" };
    }
    if (!turnKey) return { kind: "missing_key", missing: "llm" };
    const sttKey: { provider: ProviderId; label: string } = {
      provider: stt.option.keyProvider,
      label: stt.keyLabel,
    };
    const startedAt = this.#deps.now().toISOString();
    return {
      providers: {
        speechToText: { provider: stt.option.keyProvider, model: stt.option.model },
        llm: { provider: llm.option.id, model: llm.option.model },
      },
      llm: { provider: llm.option.id, model: llm.option.model },
      getModelKey: () => this.#deps.keys.reveal(llm.option.keyProvider, llm.keyLabel),
      createAdapter: () => this.#deps.createAdapter(stt.option),
      getCredential: (_sessionId) => async (signal) => {
        const key = await this.#deps.keys.reveal(sttKey.provider, sttKey.label);
        if (!key) throw new VoiceError("provider_rejected", "the key is no longer on this device");
        return mintCredential(this.#deps.fetch, {
          provider: stt.option.keyProvider,
          key,
          signal,
        });
      },
      keyterms: (created) => created.keyterms[stt.option.keyProvider],
      start: (created) => ({
        entities: created.entities,
        startedAt,
        timeZone: this.#deps.timeZone(),
        focusEntityId: created.focusEntityId ?? null,
        policy: created.policy ?? null,
      }),
      fake: null,
      witness: this.#groqWitness(keys),
    };
  }

  /**
   * The Groq witness on the device's key, with consent (decision 8); otherwise why there's none.
   * Null when the app wires no witness at all.
   */
  #groqWitness(keys: readonly StoredKeyMeta[]): SessionPlan["witness"] {
    const { witnessSetting, createWitness } = this.#deps;
    if (!witnessSetting || !createWitness) return null;
    const status = witnessStatus(witnessSetting(), keys);
    const groqKey = keys.find((key) => key.provider === "groq");
    if (status === "on" && groqKey) {
      const runner = createWitness(() => this.#deps.keys.reveal("groq", groqKey.label));
      return { setup: { status: "on", runner }, view: { status: "on", source: "groq" } };
    }
    const off = status === "on" ? "no_key" : status;
    return {
      setup: { status: off, provider: WITNESS_PROVIDER, model: WITNESS_MODEL },
      view: { status: off, source: "groq" },
    };
  }

  /** Fake mode's scripted witness, when the page asked for one; otherwise none at all. */
  #fakeWitness(fake: FakeVoice): SessionPlan["witness"] {
    const runner = fake.createWitness();
    if (runner) return { setup: { status: "on", runner }, view: { status: "on", source: "fake" } };
    if (!this.#deps.witnessSetting) return null;
    return {
      setup: { status: "off", provider: WITNESS_PROVIDER, model: WITNESS_MODEL },
      view: { status: "off", source: "fake" },
    };
  }

  async #openSession(generation: number, input: StartInput): Promise<LiveSession | null> {
    try {
      if (!this.#deps.online()) return this.#fail(generation, { kind: "offline" });
      const plan = await this.#plan(input);
      if (generation !== this.#generation) return null;
      if ("kind" in plan) return this.#fail(generation, plan);
      const created = await createSession(
        this.#deps.fetch,
        plan.providers,
        input.account?.id ?? null,
      );
      if (generation !== this.#generation) return null;
      if (!created.ok) {
        return this.#fail(generation, {
          kind: "session",
          error: created.error,
          ...(created.retryAfterSeconds === undefined
            ? {}
            : { retryAfterSeconds: created.retryAfterSeconds }),
        });
      }
      const store = new SessionStore(created.sessionId, { now: this.#deps.clock });
      const begin = plan.start(created);
      const client = this.#deps.createClient({
        sessionId: created.sessionId,
        url: created.edgeUrl,
        getTicket: createTicketFetcher({ sessionId: created.sessionId, fetch: this.#deps.fetch }),
        initialTicket: {
          ticket: created.ticket,
          ticketExpiresAt: created.ticketExpiresAt,
          edgeUrl: created.edgeUrl,
        },
        store,
        // A hidden iOS page: stop capture first, so the last turn reaches the outbox.
        onSuspend: () => this.#suspendCapture(),
        // A sealed session's tray reviews go to the web route, with the same review ids.
        reviewRoute: createReviewRoute({ sessionId: created.sessionId, fetch: this.#deps.fetch }),
        // And its typed corrections and skips (WP13) to the corrections route.
        correctionRoute: correctionRoute(created.sessionId, this.#deps.fetch),
        ...this.#deps.clientOptions,
      });
      const witnessSetup = plan.witness?.setup;
      const live: LiveSession = {
        sessionId: created.sessionId,
        store,
        client,
        plan,
        keyterms: plan.keyterms(created),
        marks: new TurnMarksRecorder((turnId, marks) => client.sendMetric(turnId, marks)),
        witness: witnessSetup
          ? new SessionWitness({
              client,
              setup: () => witnessSetup,
              ...(this.#deps.clientOptions?.clock ? { clock: this.#deps.clientOptions.clock } : {}),
            })
          : null,
        engine: null,
        unsubscribe: () => {},
        begin,
        held: created.held ?? null,
        index: null,
        modelAbort: new AbortController(),
        modelFetch: {
          turn: this.#modelFetch(plan, "turn"),
          recap: this.#modelFetch(plan, "recap"),
        },
        modelQueue: Promise.resolve(),
        openedAt: this.#deps.clock(),
        callStarts: [],
        seen: 0,
        connection: store.getState().connection.state,
        everOpen: false,
        silent: initialSilentResponse,
        silentTimer: null,
        stopTimer: null,
      };
      live.unsubscribe = store.subscribe(() => this.#onStore(live));
      this.#live = live;
      client.start();
      client.sendStart({ providers: plan.providers, ...begin });
      // The route ignores an account the CRM no longer holds: then the debrief has none, and says so.
      const picked = input.account ?? null;
      const account =
        picked && created.focusEntityId?.toLowerCase() === picked.id.toLowerCase() ? picked : null;
      if (picked && !account) {
        this.#log("error", `${picked.name} isn't in your CRM now, so this debrief has no account.`);
      }
      this.#update({
        phase: "live",
        store,
        sessionId: created.sessionId,
        entities: begin.entities,
        account,
        focusEntityId: begin.focusEntityId,
        providers: plan.providers,
        witness: plan.witness?.view ?? null,
        reviews: client,
        sealed: false,
      });
      return live;
    } catch {
      return this.#fail(generation, { kind: "session", error: "server_error" });
    }
  }

  #fail(generation: number, problem: StartProblem): null {
    if (generation === this.#generation) {
      this.#capture({ type: "reset" });
      void this.#releaseCapture();
      this.#teardownSession();
      this.#update({ phase: "setup", problem, store: null, sessionId: null, account: null });
    }
    return null;
  }

  // ─── Capture ───────────────────────────────────────────────────────────────────────────────

  /** Applies a capture-machine event and performs its `release` effect. */
  #capture(event: CaptureEvent): void {
    const step = captureTransition(this.#state.capture, event);
    if (!sameCapture(step.capture, this.#state.capture)) this.#update({ capture: step.capture });
    for (const effect of step.effects) {
      if (effect.type === "release") void this.#releaseCapture();
    }
  }

  /** Asks for the microphone, waits for the session, and starts the engine on both. */
  async #arm(generation: number, audioContext: AudioContext | undefined): Promise<void> {
    const discard = () => void audioContext?.close().catch(() => {});
    this.#capture({ type: "arm" });
    let mic: Microphone;
    try {
      mic = await this.#deps.openMicrophone();
    } catch (error) {
      discard();
      if (generation !== this.#generation) return;
      const code = isVoiceError(error) ? error.code : "device_unavailable";
      this.#capture({ type: "mic_failed", code });
      this.#log("error", VOICE_ERROR_COPY[code].title);
      return;
    }
    if (generation !== this.#generation) {
      mic.close();
      discard();
      return;
    }
    this.#mic = mic;
    this.#capture({ type: "mic_granted" });
    const live = await this.#sessionReady;
    if (!live || generation !== this.#generation || this.#mic !== mic) {
      if (this.#mic === mic) this.#mic = null;
      mic.close();
      discard();
      return;
    }
    await this.#startEngine(live, mic, audioContext, generation);
  }

  async #startEngine(
    live: LiveSession,
    mic: Microphone,
    audioContext: AudioContext | undefined,
    generation: number,
  ): Promise<void> {
    // A replacement carries on the session's audio clock from the engine before it, read once
    // that one has stopped: until then its last turn can still add audio.
    const previous = live.engine;
    if (previous) {
      try {
        await previous.stop(); // already called; a second call waits on the same stop
      } catch {
        // It stopped as far as it could; its clock is final either way.
      }
      if (generation !== this.#generation || this.#mic !== mic) {
        if (this.#mic === mic) this.#mic = null;
        mic.close();
        void audioContext?.close().catch(() => {});
        return;
      }
    }
    const mode = this.#state.mode;
    const clips = this.#deps.clips;
    const audioClockStartMs = previous?.audioClockMs ?? 0;
    const engine = this.#deps.createEngine({
      adapter: live.plan.createAdapter({
        turn: this.#state.turnsSent,
        mode,
        audioClockMs: audioClockStartMs,
      }),
      getCredential: live.plan.getCredential(live.sessionId),
      mode,
      audioClockStartMs,
      // Each turn's audio is kept for a witness that runs, and for the device's evidence clips.
      turnAudio: (live.witness?.recordsAudio ?? false) || (clips?.enabled() ?? false),
      // Hands-free hears whatever the speakers play: a clip playing here mustn't become a turn.
      ...(clips && mode === "hands_free" ? { isMuted: () => clips.playing() } : {}),
      ...this.#deps.engineOptions,
    });
    live.engine = engine;
    this.#engine = engine;
    this.#engineState = "idle";
    this.#detachEngine = engine.on((event) => this.#onEngineEvent(live, engine, event));
    this.#detachBridge = connectEngine(engine, live.client, {
      llm: () => live.plan.llm,
      extract: (turnId, utterances, deliver) => {
        live.modelQueue = live.modelQueue
          .then(async () => {
            if (this.#live !== live || live.modelAbort.signal.aborted) return;
            const now = this.#deps.clock();
            live.callStarts = live.callStarts.filter(
              (at) => now - at < DEVICE_CALL_LIMITS.turnWindowMs,
            );
            if (
              now - live.openedAt >= DEVICE_CALL_LIMITS.captureMs ||
              live.callStarts.length >= DEVICE_CALL_LIMITS.turnsPerWindow
            ) {
              live.client.reportIssue({
                code:
                  now - live.openedAt >= DEVICE_CALL_LIMITS.captureMs
                    ? "duration_limit"
                    : "turn_limit",
                retryable: false,
              });
              live.witness?.turnDropped(turnId);
              return;
            }
            live.callStarts.push(now);
            const { begin, plan } = live;
            const result = await (this.#deps.modelCall ?? deviceModelCall)({
              turnId,
              utterances,
              sessionId: live.sessionId,
              llm: plan.llm,
              callTime: begin.startedAt,
              timeZone: begin.timeZone,
              openAccount:
                plan.promptAccount !== undefined
                  ? plan.promptAccount
                  : (begin.entities.find((e) => e.id === begin.focusEntityId)?.name ?? null),
              ...knownContacts(live),
              key: plan.getModelKey,
              fetch: live.modelFetch.turn,
              signal: live.modelAbort.signal,
              onRateLimit: (waitMs) => this.#modelWaits(live, waitMs),
            });
            if (this.#live === live && !live.modelAbort.signal.aborted) deliver(result);
          })
          .catch(() => {
            live.client.reportIssue({ code: "bad_message", retryable: false });
          });
      },
      ...(live.witness ? { witness: live.witness } : {}),
      takeCorrection: () => this.#takeCorrection(),
    });
    try {
      await engine.start({
        stream: mic.stream,
        keyterms: live.keyterms,
        signal: new AbortController().signal,
        ...(audioContext ? { audioContext } : {}),
      });
    } catch (error) {
      if (generation !== this.#generation || this.#engine !== engine) return;
      const code = isVoiceError(error) ? error.code : "audio_unavailable";
      this.#capture({ type: "engine_error", code, retryable: false });
    }
  }

  /** Stops the engine, then the microphone. The engine's last turn still goes out, and counts. */
  #releaseCapture(): Promise<void> {
    const engine = this.#engine;
    const mic = this.#mic;
    const detachEngine = this.#detachEngine;
    const detachBridge = this.#detachBridge;
    if (engine) this.#speechEnds();
    this.#engine = null;
    this.#mic = null;
    this.#detachEngine = null;
    this.#detachBridge = null;
    this.levels.reset();
    if (this.#state.switching) this.#update({ switching: false });
    if (this.#state.pressed || this.#state.partial !== null) {
      this.#update({ pressed: false, partial: null });
    }
    if (!engine && !mic) return this.#releasing;
    this.#releasing = (async () => {
      if (engine) {
        try {
          await engine.stop();
        } catch {
          // Stopping is best effort; the microphone still closes.
        }
      }
      detachEngine?.();
      detachBridge?.();
      mic?.close();
      this.#outputSafe();
    })();
    return this.#releasing;
  }

  /** The microphone is off: play anything that was waiting for silence. */
  #outputSafe(): void {
    const live = this.#live;
    const safe = isAudioOutputSafe({ ios: this.#deps.ios, micTrackLive: false, recording: false });
    if (live) this.#silent(live, { type: "output", safe });
    this.#deps.speech.flush(safe);
  }

  #onEngineEvent(live: LiveSession, engine: CaptureEngine, event: VoiceEvent): void {
    if (this.#live !== live) return;
    if (event.type === "turn_audio") {
      // From the running engine, or one finishing its last turn as it stops: either way, the turn
      // is this session's.
      this.#keepClip(live, event);
      return;
    }
    const at = this.#deps.clock();
    if (this.#engine !== engine) {
      // An engine on its way out (replaced by `H`, or stopped by a pause or the end) finishes its
      // last turn as it stops: that turn counts and gets its marks. Nothing else of the engine
      // reaches the machine or the screen, so it can't touch whatever runs next.
      if (event.type === "final") live.marks.final(event.turnId, at);
      else if (event.type === "turn_end") this.#countTurn(live, engine, event, at);
      return;
    }
    switch (event.type) {
      case "state": {
        const previous = this.#engineState;
        this.#engineState = event.state;
        if (previous === "recording" && event.state !== "recording") live.marks.speechStopped(at);
        if (this.#state.switching && event.state !== "starting") this.#update({ switching: false });
        this.#capture({ type: "engine_state", state: event.state });
        this.#watchQuiet();
        this.#silent(live, {
          type: "output",
          safe: isAudioOutputSafe({
            ios: this.#deps.ios,
            micTrackLive: this.#mic !== null,
            recording: event.state === "recording",
          }),
        });
        return;
      }
      case "error":
        this.#capture({ type: "engine_error", code: event.code, retryable: event.retryable });
        this.#log("error", VOICE_ERROR_COPY[event.code].title);
        return;
      case "partial":
        this.#update({ partial: event.text });
        if (event.text.trim() !== "") this.#wordsHeard();
        return;
      case "final": {
        live.marks.final(event.turnId, at);
        this.#update({ partial: null });
        const before = this.#saying?.turnId === event.turnId ? `${this.#saying.text} ` : "";
        this.#saying = { turnId: event.turnId, text: before + event.utterance.text };
        this.#wordsHeard();
        return;
      }
      case "turn_end": {
        this.#countTurn(live, engine, event, at);
        const said = this.#saying?.turnId === event.turnId ? this.#saying.text : "";
        this.#saying = null;
        live.index ??= buildLinkIndex(live.begin.entities);
        const done = saysDone(said, live.index);
        if (done !== null) this.#quiet.saidDone(done); // hands-free only: otherwise it isn't running
        return;
      }
      case "level":
        this.levels.set(event.mic, event.agent);
        return;
      default:
        return;
    }
  }

  /** Runs the quiet clock while a hands-free engine listens, and drops its question otherwise. */
  #watchQuiet(): void {
    const { capture, mode, phase, allDone } = this.#state;
    if (
      phase === "live" &&
      mode === "hands_free" &&
      (capture.state === "armed" || capture.state === "recording")
    ) {
      this.#quiet.start();
      return;
    }
    // Reconnecting, or a microphone error: the rep can't be heard, so quiet says nothing.
    this.#quiet.stop();
    if (allDone !== null && !this.#state.suspended) this.#update({ allDone: null });
  }

  /** The rep is talking: not done after all. */
  #wordsHeard(): void {
    if (this.#state.mode !== "hands_free") return;
    if (this.#state.allDone !== null) this.#update({ allDone: null });
    this.#quiet.restart();
  }

  /** A turn went out: its marks, the count, the fake's next line, and the wait for its answer. */
  #countTurn(
    live: LiveSession,
    engine: CaptureEngine,
    event: VoiceEventOf<"turn_end">,
    at: number,
  ): void {
    // The engine's own mode: after `H`, the screen's is already the next engine's.
    live.marks.turnEnded(event.turnId, event.trigger, engine.mode, at);
    const turnsSent = this.#state.turnsSent + 1;
    const fake = this.#state.fake;
    this.#update({
      turnsSent,
      // Only the running engine's turn clears the live line; an old engine's mustn't touch it.
      ...(engine === this.#engine ? { partial: null } : {}),
      fake: fake
        ? { ...fake, nextLine: live.plan.fake?.scenario.turns[turnsSent]?.text ?? null }
        : null,
    });
    this.#silent(live, { type: "turn_sent", turnId: event.turnId });
  }

  /**
   * A turn's audio, kept as its evidence clip while clips are on: the audio itself, or, for a turn
   * that ran past the cap, the fact that it was too long to keep. A turn with no audio of its own
   * keeps nothing.
   */
  #keepClip(live: LiveSession, event: VoiceEventOf<"turn_audio">): void {
    const clips = this.#deps.clips;
    if (!clips || !event.audio || !clips.enabled()) return;
    clips.keep({ sessionId: live.sessionId, turnId: event.turnId, audio: event.audio });
  }

  /**
   * The running engine is going out of service and finishes its last turn as it stops: speech
   * still going on ends now, so that turn's latency counts from here.
   */
  #speechEnds(): void {
    const marks = this.#live?.marks;
    if (!marks) return;
    const at = this.#deps.clock();
    if (this.#state.pressed) marks.released(at);
    else if (this.#engineState === "recording") marks.speechStopped(at);
  }

  #speakCorrection(request: SpokenRequest): Promise<CorrectionOutcome> {
    if (this.#armed !== null || this.#state.pressed || !canSpeakCorrections(this.#state)) {
      return Promise.resolve({ ok: false, code: "unavailable" });
    }
    // The bridge gives the armed correction to the next turn that ends. A turn released but still
    // waiting on its finals ends first, so arming now would make it the correction, and send the
    // correction's own words to be extracted. The engine reports armed, unpressed in push-to-talk,
    // only when no turn waits: then the next turn to end is the one this press starts.
    if (this.#engineState !== "armed") return Promise.resolve({ ok: false, code: "busy" });
    return new Promise((resolve) => {
      let done = false;
      const timer = this.#timers.setTimeout(() => {
        // Never read: whatever's still armed goes, and push-to-talk comes up.
        if (this.#armed?.settle === settle) this.#armed = null;
        if (this.#state.pressed) this.release();
        settle({ ok: false, code: "unavailable" });
      }, SPOKEN_CORRECTION_WAIT_MS);
      const settle = (outcome: CorrectionOutcome) => {
        if (done) return;
        done = true;
        this.#timers.clearTimeout(timer);
        resolve(outcome);
      };
      this.#armed = {
        correction: {
          correctionId: uuidv7(),
          proposalId: request.proposalId,
          field: request.field,
          ...(request.questionId ? { questionId: request.questionId } : {}),
          settled: (delivery) =>
            settle(delivery.ok ? { ok: true } : { ok: false, code: failureOf(delivery.code) }),
        },
        settle,
      };
      this.press();
      if (!this.#state.pressed) {
        this.#armed = null;
        settle({ ok: false, code: "unavailable" });
      }
    });
  }

  /** The bridge, at a turn's end: the armed correction, which that turn's words are. */
  #takeCorrection(): ArmedCorrection | undefined {
    const armed = this.#armed;
    this.#armed = null;
    return armed?.correction;
  }

  /**
   * "Not done": the question goes away and hands-free listens on, or again. Call it from the click
   * or key press itself: listening again makes a new AudioContext.
   */
  keepListening(): void {
    if (this.#state.mode !== "hands_free") return;
    if (this.#state.suspended) {
      this.resumeCapture();
    } else if (this.#state.allDone !== null) {
      this.#update({ allDone: null });
      this.#quiet.restart();
    }
  }

  /**
   * Push-to-talk down. `at` is the DOM event's timestamp, on the page's clock. In hands-free, where
   * there's no press, the key answers "All done?" with "not yet" and wakes paused listening.
   */
  press(): void {
    const { capture, mode, pressed } = this.#state;
    if (mode === "hands_free") {
      this.keepListening();
      return;
    }
    if (pressed || !this.#engine) return;
    if (!CAPTURE_RUNNING.has(capture.state)) return;
    if (capture.state === "provider_unavailable") this.#capture({ type: "retry" });
    // The rep is talking, not listening: a clip still playing stops, so it can't ride along.
    if (this.#deps.clips?.playing()) this.#deps.clips.stop();
    this.#update({ pressed: true });
    this.#engine.pushToTalk(true);
  }

  /** Push-to-talk up: the turn's speech is over. */
  release(at: number = this.#deps.clock()): void {
    if (!this.#state.pressed) return;
    this.#update({ pressed: false });
    this.#live?.marks.released(at);
    this.#engine?.pushToTalk(false);
  }

  /**
   * `H`: switches between push-to-talk and hands-free. The engine's mode is fixed when it starts,
   * so a running engine is replaced on the same microphone, and the new one carries on its audio
   * clock. Call it from the key press itself.
   */
  toggleHandsFree(): void {
    if (this.#state.pressed) this.release();
    const mode: CaptureMode = this.#state.mode === "push_to_talk" ? "hands_free" : "push_to_talk";
    const pausedByQuiet = this.#state.suspended && this.#state.allDone !== null;
    this.#quiet.stop();
    this.#talkMode(mode);
    this.#update({ partial: null, allDone: null });
    this.#log("action", mode === "hands_free" ? "Hands-free on." : "Push-to-talk on.");
    // Hands-free had paused itself: choosing push-to-talk is choosing to go on.
    if (pausedByQuiet) {
      this.resumeCapture();
      return;
    }
    const live = this.#live;
    const mic = this.#mic;
    const engine = this.#engine;
    if (!live || !mic || !engine) return;
    this.#update({ switching: true });
    // The next engine connects afresh, so the last one's provider error is no longer the case.
    if (this.#state.capture.state === "provider_unavailable") this.#capture({ type: "retry" });
    this.#speechEnds();
    const audioContext = this.#deps.createAudioContext();
    const generation = this.#generation;
    const detachEngine = this.#detachEngine;
    const detachBridge = this.#detachBridge;
    // The old engine finishes its last turn as it stops: the turn goes out, counts, and gets its
    // marks, but none of the old engine's states reach the machine (see #onEngineEvent).
    this.#engine = null;
    this.#detachEngine = null;
    this.#detachBridge = null;
    this.#releasing = (async () => {
      try {
        await engine.stop();
      } catch {
        // Replaced either way.
      }
      detachEngine?.();
      detachBridge?.();
      if (generation !== this.#generation || this.#mic !== mic) {
        void audioContext?.close().catch(() => {});
        return;
      }
      await this.#startEngine(live, mic, audioContext, generation);
    })();
  }

  /** Stops capture but keeps the session: a pause, a hidden iOS page, or navigation on iOS. */
  #suspendCapture(): Promise<void> {
    if (!this.#engine && !this.#mic) return this.#releasing;
    this.#quiet.stop();
    this.#update({ suspended: true, allDone: null });
    this.#capture({ type: "disarm" });
    return this.#releasing;
  }

  pauseCapture(): void {
    if (this.#state.phase === "live") void this.#suspendCapture();
  }

  /**
   * Arms again after a pause or a microphone error. Call it from the click itself: it makes a
   * new AudioContext.
   */
  resumeCapture(): void {
    if (this.#state.phase !== "live" || this.#engine || this.#mic) return;
    const audioContext = this.#deps.createAudioContext();
    this.#update({ suspended: false, allDone: null });
    if (this.#state.capture.state !== "idle") this.#capture({ type: "disarm" });
    void this.#arm(this.#generation, audioContext);
  }

  /**
   * "Try again" after a provider error. Hands-free reconnects now, with what was said meanwhile; in
   * push-to-talk the next press does.
   */
  retryProvider(): void {
    this.#capture({ type: "retry" });
    this.#engine?.retry();
  }

  /** `P`: pauses and resumes live updates on screen (WCAG 2.2.2). Capture carries on. */
  togglePause(): void {
    const paused = !this.#state.paused;
    this.#update({ paused, frozen: paused ? (this.#live?.store.getState() ?? null) : null });
  }

  /** `Esc` or End: stops capture, sends `end`, and shows the final cost. */
  async end(): Promise<void> {
    const live = this.#live;
    if (!live || this.#state.phase !== "live") return;
    this.#quiet.stop();
    this.#update({
      phase: "ending",
      paused: false,
      frozen: null,
      suspended: false,
      allDone: null,
    });
    // Invalidate capture still in flight, such as a microphone prompt the rep hasn't answered:
    // if they grant it after ending, #arm sees a stale generation and closes the mic at once,
    // rather than starting an engine for a session that's over.
    this.#generation += 1;
    this.#capture({ type: "disarm" });
    await this.#releasing;
    // The last turn's witness goes out ahead of `end`, which SessionDO would refuse it after.
    await live.modelQueue;
    await this.#witnessSent(live);
    let recap: RecapRequest | undefined;
    try {
      recap = await this.#recapRequest(live);
    } catch {
      this.#log("connection", "The recap could not be prepared on this device.");
    }
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = this.#timers.setTimeout(
          () => reject(new Error("timeout")),
          END_ACK_TIMEOUT_MS,
        );
        live.client.end(this.#deps.now().toISOString(), recap).then(
          () => {
            this.#timers.clearTimeout(timer);
            resolve();
          },
          (error: unknown) => {
            this.#timers.clearTimeout(timer);
            reject(error);
          },
        );
      });
    } catch {
      this.#log("connection", "The session didn’t confirm the end yet; it keeps trying.");
    }
    if (this.#live !== live) return;
    live.modelAbort.abort();
    this.#update({ phase: "ended" });
    this.#awaitSeal(live);
  }

  /** Shows a rate limit's wait while it lasts. One too short to read isn't worth a notice. */
  #modelWaits(live: LiveSession, waitMs: number | null): void {
    if (this.#live !== live) return;
    this.#update({
      modelWait:
        waitMs === null || waitMs < 1_000
          ? null
          : { provider: live.plan.llm.provider, seconds: Math.ceil(waitMs / 1_000) },
    });
  }

  #modelFetch(plan: SessionPlan, operation: "turn" | "recap"): typeof fetch {
    if (plan.fake)
      return (
        plan.fake.modelFetch?.(operation) ??
        (async () => {
          throw Error("No offline cassette");
        })
      );
    return this.#deps.fetch;
  }
  async #recapRequest(live: LiveSession): Promise<RecapRequest | undefined> {
    const { llm } = live.plan;
    // The server broadcasts committed events before acknowledging them. Give the final turn
    // time to arrive so the recap quotes the transcript the server will verify.
    if (live.store.getState().pending > 0) {
      const delivered = await new Promise<boolean>((resolve) => {
        const unsubscribe = live.store.subscribe(() => {
          if (live.store.getState().pending === 0) {
            unsubscribe();
            this.#timers.clearTimeout(timer);
            resolve(true);
          }
        });
        const timer = this.#timers.setTimeout(() => {
          unsubscribe();
          resolve(false);
        }, 1_500);
      });
      if (!delivered) return undefined;
    }
    const state = live.store.getState();
    const utterances = state.events.flatMap((event): UtteranceFinalV2[] =>
      event.type === "utterance.final" && event.payload.witness !== "unbiased"
        ? [event.payload]
        : [],
    );

    const lens = this.#deps.recapLens?.() ?? null;
    const proposals = recapProposals(
      state.projections.proposals,
      (id) => live.begin.entities.find((e) => e.id === id)?.name,
    );
    const result = await (this.#deps.modelCall ?? deviceModelCall)({
      sessionId: live.sessionId,
      turnId: null,
      utterances,
      llm,
      lens,
      proposals,
      key: live.plan.getModelKey,
      fetch: live.modelFetch.recap,
      signal: live.modelAbort.signal,
      onRateLimit: (waitMs) => this.#modelWaits(live, waitMs),
    });
    return { llm, result, ...(lens ? { lens } : {}) };
  }

  /**
   * After `end` (spec WP6 step 3): the client stays open for the tray until the seal arrives, the
   * rep leaves the capture screen (`leaveScreen`), or the seal's cap has passed; then it closes
   * once what's in flight is delivered.
   */
  #awaitSeal(live: LiveSession): void {
    if (this.#state.sealed) {
      this.#stopWhenDelivered(live, 0);
      return;
    }
    if (live.stopTimer) this.#timers.clearTimeout(live.stopTimer);
    live.stopTimer = this.#timers.setTimeout(() => {
      live.stopTimer = null;
      this.#stopWhenDelivered(live, 0);
    }, SEAL_WAIT_MAX_MS);
  }

  /** SessionDO sealed the session: the tray hands over, and an ended session's client closes. */
  #onSealed(live: LiveSession): void {
    if (this.#state.sealed) return;
    this.#update({ sealed: true });
    if (this.#state.phase !== "ended") return;
    if (live.stopTimer) this.#timers.clearTimeout(live.stopTimer);
    this.#stopWhenDelivered(live, 0);
  }

  /**
   * The rep left the capture screen: an ended session's client stops waiting for the seal, and
   * closes once what's in flight is delivered. SessionDO seals on its own; the inbox has it then.
   */
  leaveScreen(): void {
    const live = this.#live;
    if (!live || this.#state.phase !== "ended" || this.#state.sealed) return;
    if (live.stopTimer) this.#timers.clearTimeout(live.stopTimer);
    this.#stopWhenDelivered(live, 0);
  }

  /** Resolves once every turn's witness is in the outbox, or after `witnessEndWaitMs`. */
  #witnessSent(live: LiveSession): Promise<void> {
    const witness = live.witness;
    if (!witness) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = this.#timers.setTimeout(
        resolve,
        this.#deps.witnessEndWaitMs ?? WITNESS_END_WAIT_MS,
      );
      void witness.idle().then(() => {
        this.#timers.clearTimeout(timer);
        resolve();
      });
    });
  }

  /**
   * Keeps the ended session's socket open for late events (the last turn's LLM usage), and until
   * the outbox has delivered everything, `end` included, for up to a minute; then closes it.
   */
  #stopWhenDelivered(live: LiveSession, waitedMs: number): void {
    live.stopTimer = this.#timers.setTimeout(() => {
      live.stopTimer = null;
      const waited = waitedMs + LATE_EVENTS_MS;
      if (live.store.getState().pending > 0 && waited < MAX_DELIVERY_WAIT_MS) {
        this.#stopWhenDelivered(live, waited);
        return;
      }
      live.client.stop();
    }, LATE_EVENTS_MS);
  }

  /** Back to the pickers after a debrief ended (or failed to start). */
  reset(): void {
    if (this.#state.phase !== "ended" && this.#state.phase !== "setup") return;
    this.#generation += 1;
    this.#teardownSession();
    this.#update({
      phase: "setup",
      problem: null,
      capture: initialCapture,
      store: null,
      sessionId: null,
      entities: [],
      account: null,
      focusEntityId: null,
      providers: null,
      activity: [],
      partial: null,
      paused: false,
      frozen: null,
      turnsSent: 0,
      fake: null,
      witness: null,
      reviews: null,
      sealed: false,
    });
  }

  /** A proposal's card was painted: the turn's last latency mark. */
  cardPainted(proposalId: string, at: number): void {
    this.#live?.marks.painted(proposalId, at);
  }

  /**
   * Stops everything: the provider unmounted (the rep left the signed-in app). The microphone
   * closes at once; SessionDO keeps what it already acknowledged.
   */
  dispose(): void {
    this.#generation += 1;
    this.#capture({ type: "reset" });
    void this.#releaseCapture();
    this.#teardownSession();
    this.#deps.speech.clear();
  }

  #teardownSession(): void {
    this.#quiet.stop();
    this.#saying = null;
    if (this.#state.allDone !== null) this.#update({ allDone: null });
    // A spoken correction still armed has no turn to ride on now.
    const armed = this.#armed;
    this.#armed = null;
    armed?.settle({ ok: false, code: "unavailable" });
    const live = this.#live;
    if (!live) return;
    this.#live = null;
    if (this.#state.modelWait) this.#update({ modelWait: null });
    live.unsubscribe();
    live.modelAbort.abort();
    live.witness?.dispose();
    if (live.silentTimer) this.#timers.clearTimeout(live.silentTimer);
    if (live.stopTimer) this.#timers.clearTimeout(live.stopTimer);
    live.client.stop();
  }

  // ─── Session events ────────────────────────────────────────────────────────────────────────

  #onStore(live: LiveSession): void {
    if (this.#live !== live) return;
    const state = live.store.getState();
    for (let index = live.seen; index < state.events.length; index++) {
      const event = state.events[index];
      const at = state.receivedAt[index] ?? this.#deps.clock();
      if (event?.type === "proposal.created") {
        live.marks.proposalArrived(event.payload.proposalId, at);
      } else if (event?.type === "session.sealed") {
        this.#onSealed(live);
      } else if (event?.type === "turn.completed") {
        const { turnId, outcome, proposalIds } = event.payload;
        live.marks.turnCompleted(turnId, proposalIds);
        this.#silent(live, { type: "completed", turnId, outcome });
        if (outcome === "proposals") {
          const types = state.projections.proposals
            .filter((proposal) => proposalIds.includes(proposal.proposalId))
            .map((proposal) => proposal.type);
          this.#deps.speech.say(turnOutcomeText(outcome, types));
          if (!this.#mic) this.#deps.speech.flush(true);
        }
      }
    }
    live.seen = state.events.length;
    this.#followConnection(live, state);
  }

  #followConnection(live: LiveSession, state: SessionState): void {
    const { connection } = state;
    if (connection.online !== this.#state.online) this.#update({ online: connection.online });
    const previous = live.connection;
    if (connection.state === previous) return;
    live.connection = connection.state;
    switch (connection.state) {
      case "open":
        if (live.everOpen) this.#log("connection", "Reconnected. Nothing was lost.");
        live.everOpen = true;
        return;
      case "backoff":
        if (previous !== "offline") this.#log("connection", "Connection lost. Reconnecting…");
        return;
      case "offline":
        this.#log("connection", "You’re offline. Earshot reconnects when you’re back.");
        return;
      case "closed":
        if (connection.reason && connection.reason !== "stopped") {
          this.#log("connection", "The session connection closed and won’t reopen.");
        }
        return;
      default:
        return;
    }
  }

  #silent(live: LiveSession, event: SilentResponseEvent): void {
    const step = silentResponseTransition(live.silent, event);
    live.silent = step.silentResponse;
    for (const effect of step.effects) {
      switch (effect.type) {
        case "start_timer":
          if (live.silentTimer) this.#timers.clearTimeout(live.silentTimer);
          live.silentTimer = this.#timers.setTimeout(() => {
            live.silentTimer = null;
            if (this.#live === live) this.#silent(live, { type: "timeout" });
          }, effect.delayMs);
          break;
        case "cancel_timer":
          if (live.silentTimer) this.#timers.clearTimeout(live.silentTimer);
          live.silentTimer = null;
          break;
        case "notify":
          if (effect.chime) this.#deps.chime();
          if (effect.reason === "timeout")
            this.#log("action", "No answer for that turn yet. Still waiting…");
          break;
      }
    }
  }
}
