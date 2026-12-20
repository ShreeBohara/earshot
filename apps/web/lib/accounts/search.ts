// The accounts list's search (Phase 7 WP3): filters as the viewer types, over the names and
// domains the page already holds. Pure and linear: each character is folded once with `charCodeAt`
// (no backtracking patterns on what the viewer types), then it's a substring test. When the
// workspace holds more companies than the list, the search past it (`GET /api/accounts?q=`) takes
// the query as `searchQuery` leaves it, on the page and on the server alike.
import type { AccountRow } from "./types";

/** The longest query the search past the list takes, in characters. */
export const SEARCH_QUERY_MAX = 100;

/**
 * A query as the search past the list takes it: trimmed, without control characters (which no
 * name holds, and which Postgres's text can't always hold), at most `SEARCH_QUERY_MAX` characters.
 * Empty means no search.
 */
export function searchQuery(query: string): string {
  let out = "";
  let length = 0;
  for (const char of query.trim()) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) continue;
    out += char;
    length += 1;
    if (length === SEARCH_QUERY_MAX) break;
  }
  return out.trim();
}

/** One character, tested alone: a letter or a digit in any script. */
const WORD_CHAR = /^[\p{L}\p{N}]$/u;

/** Lower case, accents off, runs of anything but letters and digits as one space, trimmed. */
export function foldText(text: string): string {
  let out = "";
  let space = false;
  for (const char of text.normalize("NFKD")) {
    const code = char.charCodeAt(0);
    // Combining marks (U+0300 to U+036F), which NFKD splits off accented letters.
    if (code >= 0x300 && code <= 0x36f) continue;
    if (WORD_CHAR.test(char)) {
      if (space && out !== "") out += " ";
      out += char.toLowerCase();
      space = false;
    } else {
      space = true;
    }
  }
  return out;
}

/** The accounts whose name or domain holds every word of the query, in the list's order. */
export function searchAccounts(
  accounts: readonly AccountRow[],
  query: string,
): readonly AccountRow[] {
  const words = foldText(query).split(" ").filter(Boolean);
  if (words.length === 0) return accounts;
  return accounts.filter((account) => {
    const haystack = `${foldText(account.name)} ${foldText(account.domain ?? "")}`;
    return words.every((word) => haystack.includes(word));
  });
}
