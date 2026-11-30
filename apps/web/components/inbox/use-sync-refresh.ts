"use client";
import { useEffect, useLayoutEffect, useRef } from "react";
import type { InboxData } from "@/lib/inbox/types";

export async function readSyncSession(id: string): Promise<InboxData | null> {
  try {
    const response = await fetch(`/api/sessions/${encodeURIComponent(id)}/sync`, {
      credentials: "same-origin",
      cache: "no-store",
    });
    return response.ok ? ((await response.json()) as InboxData) : null;
  } catch {
    return null;
  }
}

/** One request at a time across active debriefs. Hidden tabs wait; settled sessions stop polling. */
export function useSyncRefresh(ids: readonly string[], accept: (data: InboxData) => void) {
  const latest = useRef(accept);
  useEffect(() => {
    latest.current = accept;
  });
  const key = [...new Set(ids)].sort().join(",");
  useEffect(() => {
    if (!key) return;
    let active = true;
    let timer: number;
    async function read() {
      if (document.visibilityState === "visible") {
        for (const id of key.split(",")) {
          const data = await readSyncSession(id);
          if (!active) return;
          if (data) latest.current(data);
        }
      }
      if (active) timer = window.setTimeout(read, 3000);
    }
    timer = window.setTimeout(read, 300);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [key]);
}

/** A sync can remove a focused Retry, Undo, or the entire reviewed row when a conflict reopens it.
 * Restore focus only when the browser lost it; a user who moved elsewhere keeps their focus. */
export function useSyncFocus() {
  const pending = useRef<{ element: Element; proposalId: string } | null>(null);
  useLayoutEffect(() => {
    const last = pending.current;
    if (!last || last.element === document.activeElement) return;
    pending.current = null;
    if (document.activeElement !== document.body || last.element.isConnected) return;
    const selector = `[data-proposal-id="${CSS.escape(last.proposalId)}"]`;
    document
      .querySelector<HTMLElement>(`article${selector}, [data-slot=reviewed]${selector}`)
      ?.focus();
  });
  return (data: InboxData) => {
    const element = document.activeElement;
    const id = element?.closest<HTMLElement>("[data-slot=reviewed]")?.dataset.proposalId;
    if (element && id && data.sessions.some((s) => s.proposals.some((p) => p.proposalId === id)))
      pending.current = { element, proposalId: id };
  };
}
