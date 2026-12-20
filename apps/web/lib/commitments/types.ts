// What the commitment ledger reads (Phase 7 WP4, docs/adr/0059): the viewer's commitments, each
// with its account, its quoted words, and the debrief it came from; "today" in the rep's time
// zone; and the kept rates. Plain data, so the server can hand it to the client components.
import type { CommitmentOwner, CommitmentStatus } from "@earshot/core";

export type { CommitmentOwner, CommitmentStatus };

/** How the owner was decided: read from the rep's words, assumed, or set by the rep. */
export type OwnerSource = "said" | "assumed" | "set";

/** An account as the ledger names it: its company. */
export interface LedgerAccount {
  readonly id: string;
  readonly name: string;
}

/** The rep's words a commitment rests on: its promise's quote, in the turn that said it. */
export interface HeardWords {
  /** The whole turn. */
  readonly turn: string;
  /** Where the quote is in the turn: [start, end) in UTF-16 code units. */
  readonly span: readonly [number, number];
  /** Where it is in the debrief's audio, for the play button. */
  readonly audioMs: readonly [number, number];
}

export interface LedgerCommitment {
  readonly id: string;
  readonly proposalId: string;
  readonly text: string;
  readonly counterpart: string | null;
  /** YYYY-MM-DD, or null. */
  readonly dueDate: string | null;
  readonly owner: CommitmentOwner;
  readonly ownerSource: OwnerSource;
  readonly status: CommitmentStatus;
  /** False once no accepted proposal backs it: kept because the rep changed its status. */
  readonly backed: boolean;
  /** ISO 8601, or null until the rep changes the status. */
  readonly statusChangedAt: string | null;
  /** When it was said: the turn's time. ISO 8601. */
  readonly saidAt: string;
  /** The account of its record, or null for a new record or one no account holds. */
  readonly account: LedgerAccount | null;
  /** Null when the turn can't be read (a typed correction's, or one since deleted). */
  readonly heard: HeardWords | null;
  /** The debrief, as far as its clips go. */
  readonly session: {
    readonly sessionId: string;
    readonly startedAt: string;
    readonly endedAt: string | null;
  };
}

export interface KeptRateView {
  readonly kept: number;
  readonly missed: number;
  /** kept ÷ (kept + missed), or null below three of them: not enough yet. */
  readonly rate: number | null;
}

export interface KeptRates {
  readonly rep: KeptRateView;
  readonly prospect: KeptRateView;
}

export interface Ledger {
  /** The viewer's commitments, or the filtered account's: open and done. */
  readonly commitments: readonly LedgerCommitment[];
  /** Today in the rep's time zone, YYYY-MM-DD: what "overdue" and "this week" are counted from. */
  readonly today: string;
  /** The rep's time zone: their latest debrief's, else UTC. */
  readonly timeZone: string;
  /** Over all the viewer's commitments, whatever the filter. */
  readonly rates: KeptRates;
  /** The account `?account=` names, when the workspace holds it. */
  readonly account: LedgerAccount | null;
  /** True when `?account=` names no account in the workspace: the list is unfiltered. */
  readonly accountMissing: boolean;
  /** True when the viewer has more commitments than one load reads. */
  readonly truncated: boolean;
}

/** The account page's commitments: the account's open ones, both sides, overdue first. */
export interface AccountCommitmentsView {
  readonly open: readonly LedgerCommitment[];
  readonly today: string;
}
