// How the rep talks on this device: holding a button (the default), or hands-free. The last way used
// is the way the next debrief starts (ADR 0065), kept in this browser's localStorage like the second
// witness's answer: another device has its own.
//
// And what the microphone does right now, so every control and caption says the same true thing.
import type { CaptureMode } from "@earshot/voice";
import type { CaptureUiState } from "./controller";

/** Where the device keeps the last way the rep talked. Absent means hold to talk. */
export const TALK_MODE_KEY = "earshot.capture.talk-mode";

export const DEFAULT_TALK_MODE: CaptureMode = "push_to_talk";

export const TALK_MODE_COPY = {
  question: "How do you want to talk?",
  options: {
    push_to_talk: {
      name: "Hold to talk",
      line: "Earshot listens only while you hold the button or Space.",
    },
    hands_free: {
      name: "Hands-free",
      line: "Earshot listens from the moment you start.",
    },
  } satisfies Record<CaptureMode, { name: string; line: string }>,
} as const;

/** The last way the rep talked on this device, or null: a first visit, or storage won't say. */
export function readTalkMode(storage?: Pick<Storage, "getItem"> | null): CaptureMode | null {
  try {
    const value = storage?.getItem(TALK_MODE_KEY);
    return value === "push_to_talk" || value === "hands_free" ? value : null;
  } catch {
    return null;
  }
}

/** Remembers it. Where the browser won't, the choice still holds until the page is closed. */
export function writeTalkMode(mode: CaptureMode, storage?: Pick<Storage, "setItem"> | null): void {
  try {
    storage?.setItem(TALK_MODE_KEY, mode);
  } catch {
    // Storage full or blocked: the controller still holds the choice.
  }
}

/**
 * What the microphone does for the rep right now:
 * - `ready`: hands-free hears them, or a press will.
 * - `reconnecting`: the same; the words are kept until the speech provider is back.
 * - `unreachable`: the speech provider gave up. Talking, or a press, tries it again.
 * - `muted`: hands-free ignores the microphone while the rep plays a clip.
 * - `starting`: not yet.
 * - `off`: not at all.
 */
export type Listening = "ready" | "reconnecting" | "unreachable" | "muted" | "starting" | "off";

export function listeningOf(
  ui: Pick<CaptureUiState, "phase" | "suspended" | "switching" | "mode" | "capture">,
  clipPlaying = false,
): Listening {
  if (ui.phase === "starting") return "starting";
  if (ui.phase !== "live" || ui.suspended) return "off";
  switch (ui.capture.state) {
    case "requesting_permission":
    case "starting":
      return "starting";
    case "armed":
    case "recording":
    case "finalizing":
    case "reconnecting":
    case "provider_unavailable":
      if (ui.switching) return "starting";
      if (clipPlaying && ui.mode === "hands_free") return "muted";
      if (ui.capture.state === "reconnecting") return "reconnecting";
      return ui.capture.state === "provider_unavailable" ? "unreachable" : "ready";
    case "idle":
    case "permission_denied":
    case "device_unavailable":
      return "off";
  }
}

/** Whether the microphone is running, so a press (or Space) does something. */
export function canTalk(listening: Listening): boolean {
  return listening !== "off" && listening !== "starting";
}

/** The microphone button's caption. It claims to listen only while Earshot does. */
export function talkCaption(mode: CaptureMode, listening: Listening, pressed: boolean): string {
  if (listening === "off") return "Not listening";
  if (listening === "starting") return "Not listening yet";
  if (mode === "push_to_talk") return pressed ? "Listening… release to send" : "Hold to talk";
  switch (listening) {
    case "ready":
      return "Hands-free: listening";
    case "reconnecting":
      return "Hands-free: still listening";
    case "unreachable":
      return "Hands-free: can’t hear you";
    case "muted":
      return "Not listening while a clip plays";
  }
}
