// The account a debrief is about, chosen on the capture start screen before talking: what the
// picker offers, and its search. Plain data and one fetch, so the server page, the picker and the
// controller share the shapes.
import type { AccountMatch } from "../accounts/types";

/** The account chosen for a debrief: `selectedAccountId`, and its name to show. */
export interface CaptureAccount {
  readonly id: string;
  readonly name: string;
}

/** The query flag an account's page starts a debrief with: `/capture?account=<id>`. */
export const ACCOUNT_PARAM = "account";

/** The capture screen with an account already chosen. */
export function captureWithAccount(accountId: string): string {
  return `/capture?${ACCOUNT_PARAM}=${encodeURIComponent(accountId)}`;
}

/** The recent accounts the picker opens with. */
export const RECENT_ACCOUNTS = 6;

/** What the capture page reads for its picker. */
export interface CaptureAccounts {
  /** The workspace's accounts with the latest activity first, at most `RECENT_ACCOUNTS`. */
  readonly recent: readonly AccountMatch[];
  /** The account the address names, when the workspace holds it. */
  readonly chosen: CaptureAccount | null;
}

export const NO_ACCOUNTS: CaptureAccounts = { recent: [], chosen: null };
