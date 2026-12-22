import { CAPTURE_STATES } from "@earshot/voice/machines";
import { describe, expect, it } from "vitest";
import {
  canTalk,
  listeningOf,
  readTalkMode,
  TALK_MODE_KEY,
  talkCaption,
  writeTalkMode,
} from "@/lib/capture/talk-mode";

type Ui = Parameters<typeof listeningOf>[0];

const ui = (patch: Partial<Ui> = {}, state: Ui["capture"]["state"] = "armed"): Ui => ({
  phase: "live",
  mode: "hands_free",
  suspended: false,
  switching: false,
  capture: { state, context: { error: null, notice: null } },
  ...patch,
});

describe("the talking mode kept on this device", () => {
  it("keeps the last one, and knows none before a first choice or from an unknown value", () => {
    const kept = new Map<string, string>();
    const storage = {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    };
    expect(readTalkMode(storage)).toBeNull();
    writeTalkMode("hands_free", storage);
    expect(readTalkMode(storage)).toBe("hands_free");
    writeTalkMode("push_to_talk", storage);
    expect(readTalkMode(storage)).toBe("push_to_talk");
    kept.set(TALK_MODE_KEY, "telepathy");
    expect(readTalkMode(storage)).toBeNull();
  });

  it("says nothing and breaks nothing where storage is blocked or missing", () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readTalkMode(blocked)).toBeNull();
    expect(() => writeTalkMode("hands_free", blocked)).not.toThrow();
    expect(readTalkMode(undefined)).toBeNull();
    expect(() => writeTalkMode("hands_free", undefined)).not.toThrow();
  });
});

describe("the microphone's words", () => {
  /** Whether the caption tells a hands-free rep they're being heard. */
  const claims = (state: Ui) =>
    / (still )?listening$/.test(talkCaption(state.mode, listeningOf(state), false)) &&
    !talkCaption(state.mode, listeningOf(state), false).startsWith("Not");

  it("claims to listen in hands-free exactly while the engine hears, or keeps, the words", () => {
    const heard = CAPTURE_STATES.filter((state) => claims(ui({}, state)));
    expect(heard).toEqual(["armed", "recording", "finalizing", "reconnecting"]);
  });

  it("never claims to listen before Start, while paused or switching, or once the end has begun", () => {
    for (const state of CAPTURE_STATES) {
      for (const phase of ["setup", "starting", "ending", "ended"] as const) {
        expect(claims(ui({ phase }, state)), `${phase} ${state}`).toBe(false);
      }
      expect(claims(ui({ suspended: true }, state)), state).toBe(false);
      expect(claims(ui({ switching: true }, state)), state).toBe(false);
    }
  });

  it("offers a press in push-to-talk only when one works", () => {
    const captions = CAPTURE_STATES.map((state) => {
      const listening = listeningOf(ui({ mode: "push_to_talk" }, state));
      return [state, canTalk(listening), talkCaption("push_to_talk", listening, false)];
    });
    expect(captions).toEqual([
      ["idle", false, "Not listening"],
      ["requesting_permission", false, "Not listening yet"],
      ["starting", false, "Not listening yet"],
      ["armed", true, "Hold to talk"],
      ["recording", true, "Hold to talk"],
      ["finalizing", true, "Hold to talk"],
      ["reconnecting", true, "Hold to talk"],
      ["permission_denied", false, "Not listening"],
      ["device_unavailable", false, "Not listening"],
      ["provider_unavailable", true, "Hold to talk"], // the press tries the provider again
    ]);
    expect(talkCaption("push_to_talk", "ready", true)).toBe("Listening… release to send");
  });

  it("says why hands-free doesn't hear the rep when the provider is gone, or a clip plays", () => {
    const gone = listeningOf(ui({}, "provider_unavailable"));
    expect(talkCaption("hands_free", gone, false)).toBe("Hands-free: can’t hear you");
    expect(talkCaption("hands_free", listeningOf(ui(), true), false)).toBe(
      "Not listening while a clip plays",
    );
    // A press stops the clip, so push-to-talk is ready all the while.
    expect(listeningOf(ui({ mode: "push_to_talk" }), true)).toBe("ready");
  });
});
