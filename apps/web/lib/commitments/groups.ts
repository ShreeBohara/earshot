// The ledger's tabs and groups (Phase 7 WP4, docs/adr/0059), pure, so a node test reads every
// case. "Today" is the rep's day (./day.ts): a commitment is overdue when it's still open and was
// due before today; this week when it's due today or in the six days after; later after that.
import { addDays } from "./day";
import type { CommitmentOwner, LedgerCommitment } from "./types";

export type LedgerTab = "mine" | "theirs" | "all";
export const LEDGER_TABS: readonly LedgerTab[] = ["mine", "theirs", "all"];

/** A tab from a query parameter: Mine unless it names another. */
export function tabFrom(value: unknown): LedgerTab {
  return value === "theirs" || value === "all" ? value : "mine";
}

export type LedgerGroupKey = "overdue" | "thisWeek" | "later" | "noDate" | "done";
/** The groups in the order the page shows them. */
export const LEDGER_GROUPS: readonly LedgerGroupKey[] = [
  "overdue",
  "thisWeek",
  "later",
  "noDate",
  "done",
];

/** The last day "this week" holds: today and the six days after it. */
export function weekEnd(today: string): string {
  return addDays(today, 6);
}

/** Whether a tab shows commitments of this owner. */
export function inTab(tab: LedgerTab, owner: CommitmentOwner): boolean {
  return tab === "all" || (tab === "mine") === (owner === "rep");
}

/** The group a commitment is in on `today`. */
export function groupOf(
  row: Pick<LedgerCommitment, "status" | "dueDate">,
  today: string,
): LedgerGroupKey {
  if (row.status !== "open") return "done";
  if (row.dueDate === null) return "noDate";
  if (row.dueDate < today) return "overdue";
  return row.dueDate <= weekEnd(today) ? "thisWeek" : "later";
}

/** Whether it's open and was due before today. */
export function isOverdue(row: Pick<LedgerCommitment, "status" | "dueDate">, today: string) {
  return groupOf(row, today) === "overdue";
}

const byText = (a: LedgerCommitment, b: LedgerCommitment) =>
  a.text < b.text ? -1 : a.text > b.text ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** Due soonest first (the most overdue first), then newest said, then by words. */
function byDue(a: LedgerCommitment, b: LedgerCommitment): number {
  const due =
    (a.dueDate ?? "") < (b.dueDate ?? "") ? -1 : (a.dueDate ?? "") > (b.dueDate ?? "") ? 1 : 0;
  return due || bySaid(a, b);
}

/** Newest said first, then by words. */
function bySaid(a: LedgerCommitment, b: LedgerCommitment): number {
  return a.saidAt > b.saidAt ? -1 : a.saidAt < b.saidAt ? 1 : byText(a, b);
}

/** Latest changed first: what the rep just did is at the top of Done. */
function byChanged(a: LedgerCommitment, b: LedgerCommitment): number {
  const at = (row: LedgerCommitment) => row.statusChangedAt ?? "";
  return at(a) > at(b) ? -1 : at(a) < at(b) ? 1 : bySaid(a, b);
}

export type LedgerGroups = Readonly<Record<LedgerGroupKey, readonly LedgerCommitment[]>>;

/** A tab's commitments in their groups, each group in its order. */
export function groupLedger(
  rows: readonly LedgerCommitment[],
  today: string,
  tab: LedgerTab,
): LedgerGroups {
  const groups: Record<LedgerGroupKey, LedgerCommitment[]> = {
    overdue: [],
    thisWeek: [],
    later: [],
    noDate: [],
    done: [],
  };
  for (const row of rows) {
    if (inTab(tab, row.owner)) groups[groupOf(row, today)].push(row);
  }
  groups.overdue.sort(byDue);
  groups.thisWeek.sort(byDue);
  groups.later.sort(byDue);
  groups.noDate.sort(bySaid);
  groups.done.sort(byChanged);
  return groups;
}

/** The open ones, both sides, overdue first: the account page's order. */
export function openInOrder(
  rows: readonly LedgerCommitment[],
  today: string,
): readonly LedgerCommitment[] {
  const groups = groupLedger(rows, today, "all");
  return [...groups.overdue, ...groups.thisWeek, ...groups.later, ...groups.noDate];
}
