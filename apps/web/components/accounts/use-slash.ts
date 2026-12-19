"use client";

import { type RefObject, useEffect } from "react";
import { isTextEntry } from "@/lib/inbox/keys";

/**
 * `/` moves focus to `target` (the list's search, the account's question box), as on GitHub. A
 * single-key shortcut (WCAG 2.2 SC 2.1.4), so it follows this device's shortcuts switch
 * (Settings → Review): off, `/` types a slash and nothing else. It never acts from a text field,
 * with a modifier held, while an input method composes, or inside a dialog or a menu.
 */
export function useSlashShortcut(target: RefObject<HTMLElement | null>, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.defaultPrevented || event.repeat) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
      if (isTextEntry(event.target)) return;
      if (
        event.target instanceof Element &&
        event.target.closest("[role=dialog], [role=alertdialog], [role=menu], [role=listbox]")
      ) {
        return;
      }
      const element = target.current;
      if (!element) return;
      event.preventDefault();
      element.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [target, enabled]);
}
