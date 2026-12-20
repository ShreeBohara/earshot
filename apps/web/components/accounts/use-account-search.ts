"use client";

// The accounts list's search past the companies it holds (Phase 7 WP3): when the workspace holds
// more than the list, a pause in typing asks `GET /api/accounts?q=` for the rest. The list's own
// matches show at once; the server's arrive below them.
import { useEffect, useRef, useState } from "react";
import { searchQuery } from "@/lib/accounts/search";
import type { AccountMatch, AccountSearch } from "@/lib/accounts/types";

/** How long typing must pause before the search past the list asks the server. */
export const ACCOUNT_SEARCH_DEBOUNCE_MS = 200;

/** Asks for the workspace's companies that match `query`; null when the search failed. */
export type SearchAccounts = (query: string, signal: AbortSignal) => Promise<AccountSearch | null>;

function isMatch(value: unknown): value is AccountMatch {
  if (value === null || typeof value !== "object") return false;
  const match = value as Record<string, unknown>;
  return (
    typeof match.id === "string" &&
    typeof match.name === "string" &&
    (match.domain === null || typeof match.domain === "string")
  );
}

/** `GET /api/accounts?q=`: the workspace's companies that match, or null when it failed. */
export async function fetchAccountSearch(
  query: string,
  signal: AbortSignal,
): Promise<AccountSearch | null> {
  try {
    const response = await fetch(`/api/accounts?q=${encodeURIComponent(query)}`, {
      headers: { accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { accounts?: unknown; more?: unknown };
    if (!Array.isArray(body.accounts) || !body.accounts.every(isMatch)) return null;
    return { accounts: body.accounts, more: body.more === true };
  } catch {
    return null;
  }
}

/** Where the search past the list stands for the query typed now. */
export type PastList =
  | { readonly state: "idle" }
  | { readonly state: "searching" }
  | { readonly state: "failed" }
  | {
      readonly state: "found";
      readonly accounts: readonly AccountMatch[];
      readonly more: boolean;
    };

/**
 * The search past the list for `query`, when `enabled` (the list holds fewer companies than the
 * workspace): idle for an empty query; searching while typing pauses and the answer is on its way;
 * then found, or failed. Each new query cancels the one before. `search` is read when the pause
 * ends, so a new function each render starts nothing.
 */
export function useAccountSearch(
  query: string,
  enabled: boolean,
  search: SearchAccounts,
): PastList {
  const words = enabled ? searchQuery(query) : "";
  const [answer, setAnswer] = useState<{
    readonly words: string;
    readonly result: AccountSearch | null;
  } | null>(null);
  const latest = useRef(search);
  useEffect(() => {
    latest.current = search;
  }, [search]);

  useEffect(() => {
    if (words === "") return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      latest.current(words, controller.signal).then(
        (result) => {
          if (!controller.signal.aborted) setAnswer({ words, result });
        },
        () => {
          if (!controller.signal.aborted) setAnswer({ words, result: null });
        },
      );
    }, ACCOUNT_SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [words]);

  if (words === "") return { state: "idle" };
  if (answer === null || answer.words !== words) return { state: "searching" };
  if (answer.result === null) return { state: "failed" };
  return { state: "found", accounts: answer.result.accounts, more: answer.result.more };
}
