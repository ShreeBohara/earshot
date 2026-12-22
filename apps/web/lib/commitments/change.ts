// A change to one of the rep's commitments as the page shows it before the server answers, and
// the change that undoes it (Phase 7 WP4). Pure, so a node test reads every case; the server's
// rule is `updateCommitment` (@earshot/db), and the page shows what it answers.
import type { CommitmentChange } from "./client";
import type { LedgerCommitment } from "./types";

/** A change as the page shows it before the server answers; the row itself when it changes nothing. */
export function applyChange(
  row: LedgerCommitment,
  change: CommitmentChange,
  now: string,
): LedgerCommitment {
  if ("status" in change) {
    return row.status === change.status
      ? row
      : { ...row, status: change.status, statusChangedAt: now };
  }
  // Setting the owner it already has confirms an assumed one; once set, it's a no-op.
  return row.owner === change.owner && row.ownerSource === "set"
    ? row
    : { ...row, owner: change.owner, ownerSource: "set" };
}

/** The change that puts `before`'s field back, or null when there's nothing to undo. */
export function inverseOf(
  change: CommitmentChange,
  before: LedgerCommitment,
): CommitmentChange | null {
  if ("status" in change) return { status: before.status };
  // Confirming an assumed owner can't be unconfirmed: More still moves it.
  return change.owner === before.owner ? null : { owner: before.owner };
}
