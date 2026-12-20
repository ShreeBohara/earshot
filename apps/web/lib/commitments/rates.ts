// The kept rate (Phase 7 WP4, docs/adr/0059): kept ÷ (kept + missed), per owner, over the
// commitments due in the last 90 days, today included, shown from three of them. The server reads
// it with `keptRates` (@earshot/db); the page keeps it current as the rep marks commitments, by
// taking a changed row's old state out of the counts and putting its new one in.
import { KEPT_RATE_DAYS, KEPT_RATE_MIN } from "@earshot/core";
import { daysBetween } from "./day";
import type { KeptRates, KeptRateView, LedgerCommitment } from "./types";

export { KEPT_RATE_DAYS, KEPT_RATE_MIN };

/** Whether a due date is in the window that ends today. */
export function inRateWindow(dueDate: string | null, today: string): boolean {
  if (dueDate === null) return false;
  const ago = daysBetween(dueDate, today);
  return ago >= 0 && ago < KEPT_RATE_DAYS;
}

/** The rate from its counts. */
export function rateOf(kept: number, missed: number): KeptRateView {
  return { kept, missed, rate: kept + missed >= KEPT_RATE_MIN ? kept / (kept + missed) : null };
}

type Counted = Pick<LedgerCommitment, "owner" | "status" | "dueDate">;

/** The rates with `before` (a row as it was) replaced by `after` (as it is now). */
export function adjustRates(
  rates: KeptRates,
  before: Counted,
  after: Counted,
  today: string,
): KeptRates {
  const counts = {
    rep: { kept: rates.rep.kept, missed: rates.rep.missed },
    prospect: { kept: rates.prospect.kept, missed: rates.prospect.missed },
  };
  const count = (row: Counted, sign: 1 | -1) => {
    if (!inRateWindow(row.dueDate, today)) return;
    if (row.status === "kept") counts[row.owner].kept += sign;
    if (row.status === "missed") counts[row.owner].missed += sign;
  };
  count(before, -1);
  count(after, 1);
  return {
    rep: rateOf(Math.max(0, counts.rep.kept), Math.max(0, counts.rep.missed)),
    prospect: rateOf(Math.max(0, counts.prospect.kept), Math.max(0, counts.prospect.missed)),
  };
}
