// The commitment ledger's single-key shortcuts (Phase 7 WP4; WCAG 2.2 SC 2.1.4), on the inbox's
// rules (lib/inbox/keys.ts): j and k move between rows, x marks the row kept, m marks it missed,
// and u undoes the last change made on the page. They act only while focus is in the list, never
// from a text field, and Settings → Review's switch turns them off with the inbox's
// (`earshot.inbox.shortcuts`). x, not k, for kept: k is the inbox's "previous", and a checkbox's x
// reads as done.
import { isTextEntry, type KeyLike } from "../inbox/keys";

export type LedgerKeyAction =
  | { readonly kind: "move"; readonly step: 1 | -1 }
  | { readonly kind: "status"; readonly status: "kept" | "missed" }
  | { readonly kind: "undo" };

/**
 * The action a key asks for, or null when it isn't a shortcut here: a modifier is held, it comes
 * from a text field, an input method is composing, or it's held down (only j and k repeat).
 */
export function ledgerKeyAction(event: KeyLike): LedgerKeyAction | null {
  if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return null;
  if (isTextEntry(event.target)) return null;
  const key = event.key.toLowerCase();
  if (key === "j") return { kind: "move", step: 1 };
  if (key === "k") return { kind: "move", step: -1 };
  if (event.repeat) return null;
  if (key === "x") return { kind: "status", status: "kept" };
  if (key === "m") return { kind: "status", status: "missed" };
  if (key === "u") return { kind: "undo" };
  return null;
}

/** The keys, as Settings → Review lists them. */
export const LEDGER_SHORTCUTS: readonly {
  readonly keys: readonly string[];
  readonly action: string;
}[] = [
  { keys: ["J", "K"], action: "Next commitment, previous commitment" },
  { keys: ["X"], action: "Mark kept" },
  { keys: ["M"], action: "Mark missed" },
  { keys: ["U"], action: "Undo your last change" },
];
