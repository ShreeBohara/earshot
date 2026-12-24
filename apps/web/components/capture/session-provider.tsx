"use client";

import type { SessionState, SessionStore } from "@earshot/voice/session";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createBrowserCaptureController, isIosHomeScreenApp } from "@/lib/capture/browser";
import type { CaptureController, CaptureUiState } from "@/lib/capture/controller";
import { MODEL_PROVIDER_NAMES } from "@/lib/capture/copy";
import { canTalk, type Listening, listeningOf } from "@/lib/capture/talk-mode";
import { useClipPlaying } from "../evidence/evidence-provider";
import { type AllDone, AllDoneStatus } from "./all-done-prompt";
import { CaptureLinkContext } from "./link";
import { MiniSession } from "./mini-session";
import { useCaptureShortcuts } from "./use-capture-shortcuts";

type Capture = {
  readonly controller: CaptureController;
  /** The controller's state before it knew this browser, which is what the server rendered. */
  readonly first: CaptureUiState;
};

const CaptureContext = createContext<Capture | null>(null);

export const CAPTURE_PATH = "/capture";

/**
 * Holds the one capture controller for the signed-in app. It lives in `(app)/layout.tsx`, which
 * client navigation doesn't remount, so a debrief survives moving between pages and the docked
 * mini-session can keep it going. Leaving the signed-in app ends capture. Debriefs run on the
 * viewer's own saved keys.
 */
export function CaptureSessionProvider({
  viewerId,
  children,
}: {
  viewerId: string;
  children: ReactNode;
}) {
  const [capture] = useState((): Capture => {
    const controller = createBrowserCaptureController(viewerId);
    return { controller, first: controller.getState() };
  });
  const { controller } = capture;
  const pathname = usePathname();
  const mounts = useRef(0);

  useEffect(() => {
    mounts.current += 1;
    controller.mount();
    const online = () => controller.setOnline(navigator.onLine);
    window.addEventListener("online", online);
    window.addEventListener("offline", online);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("offline", online);
      // React's development double mount unmounts and remounts in one go: only a real unmount,
      // with no remount after it, ends capture.
      mounts.current -= 1;
      queueMicrotask(() => {
        if (mounts.current === 0) controller.dispose();
      });
    };
  }, [controller]);

  // A turn or the recap waiting out the model provider's rate limit exists only in this tab, so
  // the browser asks before closing it.
  const waiting = useSyncExternalStore(
    controller.subscribe,
    () => controller.getState().modelWait !== null,
    () => false,
  );
  useEffect(() => {
    if (!waiting) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [waiting]);

  // An iOS home-screen app loses the microphone on route changes (WebKit 212040 and 215884), so
  // capture pauses there; the rep resumes with a tap.
  useEffect(() => {
    if (pathname && isIosHomeScreenApp()) controller.pauseCapture();
  }, [pathname, controller]);

  return (
    <CaptureContext value={capture}>
      <CaptureLinkContext value={Link}>{children}</CaptureLinkContext>
    </CaptureContext>
  );
}

function useCapture(): Capture {
  const capture = use(CaptureContext);
  if (!capture) throw new Error("useCaptureController needs a <CaptureSessionProvider> above it");
  return capture;
}

export function useCaptureController(): CaptureController {
  return useCapture().controller;
}

export function useCaptureUi(): CaptureUiState {
  const { controller, first } = useCapture();
  // The loading page (app/(app)/loading.tsx) lets the frame around a page start up before the page
  // does, and by then the controller knows this browser. The page still starts from what the server
  // rendered, as React asks, and catches up at once.
  return useSyncExternalStore(controller.subscribe, controller.getState, () => first);
}

const noStore = () => () => {};
const noState = () => null;

/** The live session's state, or null before a session starts. */
export function useSessionState(store: SessionStore | null): SessionState | null {
  return useSyncExternalStore(
    store?.subscribe ?? noStore,
    store?.getState ?? noState,
    store?.getState ?? noState,
  );
}

/** What the microphone does right now: `listeningOf`, with the clip playing on this page. */
export function useListening(ui: CaptureUiState): Listening {
  return listeningOf(ui, useClipPlaying());
}

/** What the rep is doing, in a word or two, for the docked bar and the screen's status. */
export function captureStatus(ui: CaptureUiState, listening: Listening): string {
  if (ui.phase === "starting") return "Starting…";
  if (ui.phase === "ending") {
    return ui.modelWait
      ? `Ending: waiting for ${MODEL_PROVIDER_NAMES[ui.modelWait.provider]}…`
      : "Ending…";
  }
  if (ui.suspended) return ui.allDone ? "Not listening" : "Paused";
  if (ui.switching) {
    return ui.mode === "hands_free" ? "Switching to hands-free…" : "Switching to push-to-talk…";
  }
  if (listening === "muted") return "Playing a clip";
  switch (ui.capture.state) {
    case "requesting_permission":
      return "Waiting for the microphone…";
    case "starting":
      return "Starting the microphone…";
    case "armed":
      return ui.mode === "hands_free" ? "Hands-free: waiting for speech" : "Ready: hold to talk";
    case "recording":
      return "Listening";
    case "finalizing":
      return "Sending…";
    case "reconnecting":
      return "Reconnecting to speech-to-text…";
    case "provider_unavailable":
      return "Speech-to-text unavailable";
    case "permission_denied":
    case "device_unavailable":
      return "Microphone unavailable";
    case "idle":
      return "Microphone off";
  }
}

/** What the "All done?" question says, or null while there's nothing to ask. */
export function allDoneOf(ui: CaptureUiState): AllDone | null {
  if (ui.phase !== "live" || ui.allDone === null) return null;
  return { reason: ui.allDone, paused: ui.suspended, heardAnything: ui.turnsSent > 0 };
}

/** The docked mini-session, everywhere in the signed-in app except the capture screen. */
export function DockedSession() {
  const controller = useCaptureController();
  const ui = useCaptureUi();
  const state = useSessionState(ui.store);
  const pathname = usePathname();
  const docked = (ui.phase === "live" || ui.phase === "ending") && pathname !== CAPTURE_PATH;
  const listening = useListening(ui);

  useCaptureShortcuts(controller, "dock", {
    // Space also wakes hands-free after it paused itself.
    enabled: docked && (canTalk(listening) || ui.allDone !== null),
  });

  if (!docked) return null;
  // The biased stream's lines: the second witness's never stand in for what was heard.
  const utterances = (state?.projections.utterances ?? []).filter((u) => u.witness !== "unbiased");
  const allDone = allDoneOf(ui);
  return (
    <>
      {/* Keeps the page's end clear of the fixed bar. */}
      <div aria-hidden="true" className="h-16" />
      <AllDoneStatus allDone={allDone} keys="dock" />
      <MiniSession
        levels={controller.levels}
        status={captureStatus(ui, listening)}
        account={ui.account?.name ?? null}
        lastLine={ui.partial ?? utterances.at(-1)?.text ?? null}
        proposalCount={state?.projections.proposals.length ?? 0}
        mode={ui.mode}
        pressed={ui.pressed}
        listening={listening}
        suspended={ui.suspended}
        allDone={allDone !== null}
        onPress={() => controller.press()}
        onRelease={(at) => controller.release(at)}
        onResume={() => controller.resumeCapture()}
        onEnd={() => void controller.end()}
        href={CAPTURE_PATH}
      />
    </>
  );
}
