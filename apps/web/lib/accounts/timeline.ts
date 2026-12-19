// The account's timeline in pages (Phase 7 WP3). Pure: the loader works out which debriefs belong
// to the account (./membership.ts) and reads the CRM's changes; these page them.
//
// A page is `ACCOUNT_PAGE_SIZE` debriefs, newest first, with the CRM's changes interleaved by time.
// Each change goes on exactly one page: the one whose window holds it. A page's window runs from
// its oldest debrief's start (inclusive) to the start of the debrief before the page (exclusive);
// the first page's has no upper end, and the last page's no lower one, so a change older than
// every debrief still shows, on the last page.
import { olderCursor, parseOlderCursor } from "@/lib/inbox/pages";
import type { TimelineChange, TimelineDebrief, TimelineItem } from "./types";

/** Debriefs a page holds: each carries its turns and proposals, so five is already a long page. */
export const ACCOUNT_PAGE_SIZE = 5;

/** A debrief's place in the order: when it started, then its id. */
export interface DebriefKey {
  readonly sessionId: string;
  readonly startedAt: string;
}

/** Code-unit order: ISO times and lower-case ids sort as their values. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Newest first; debriefs that started at the same instant, larger id first (as the inbox). */
export function newestFirst(a: DebriefKey, b: DebriefKey): number {
  return compareText(b.startedAt, a.startedAt) || compareText(b.sessionId, a.sessionId);
}

export interface PagePlan {
  /** The page's debriefs, newest first. */
  readonly sessions: readonly DebriefKey[];
  /** The changes the page holds: `from` ≤ changedAt < `to`; null for no bound. */
  readonly from: string | null;
  readonly to: string | null;
  readonly older: string | null;
}

/**
 * The page of `ordered` (every debrief in the account, newest first) after `before`, the cursor
 * the previous page gave; the first page without one. A cursor that doesn't parse is the first page.
 */
export function planPage(
  ordered: readonly DebriefKey[],
  before: string | null | undefined,
  size: number = ACCOUNT_PAGE_SIZE,
): PagePlan {
  const cursor = parseOlderCursor(before);
  const after = cursor
    ? { sessionId: cursor.sessionId, startedAt: cursor.startedAt.toISOString() }
    : null;
  const start = after ? ordered.findIndex((key) => newestFirst(after, key) < 0) : 0;
  const from = start < 0 ? ordered.length : start;
  const sessions = ordered.slice(from, from + size);
  const last = sessions.at(-1);
  const more = ordered.length > from + sessions.length;
  return {
    sessions,
    from: more && last ? last.startedAt : null,
    to: after ? after.startedAt : null,
    older: more && last ? olderCursor(last) : null,
  };
}

/** Whether a change falls in a page's window. */
export function inWindow(changedAt: string, plan: Pick<PagePlan, "from" | "to">): boolean {
  const at = Date.parse(changedAt);
  if (plan.from !== null && at < Date.parse(plan.from)) return false;
  if (plan.to !== null && at >= Date.parse(plan.to)) return false;
  return true;
}

/** Fields in the order the header lists them; others after, by name. */
const FIELD_ORDER = ["name", "stage", "amount", "closeDate"];

function fieldRank(field: string): number {
  const at = FIELD_ORDER.indexOf(field);
  return at < 0 ? FIELD_ORDER.length : at;
}

/** Changes made at one instant (one sync writes several): by record, then as the header lists them. */
function sameInstant(a: TimelineChange, b: TimelineChange): number {
  return (
    compareText(a.entityName, b.entityName) ||
    fieldRank(a.field) - fieldRank(b.field) ||
    compareText(a.field, b.field) ||
    compareText(a.id, b.id)
  );
}

/**
 * The page's items, newest first: its debriefs by when they started, and the changes in its
 * window by when they were made. A change at a debrief's very start goes above it.
 */
export function interleave(
  debriefs: readonly TimelineDebrief[],
  changes: readonly TimelineChange[],
  plan: Pick<PagePlan, "from" | "to">,
): TimelineItem[] {
  const items: { at: number; order: number; item: TimelineItem }[] = [
    ...debriefs.map((debrief, i) => ({
      at: Date.parse(debrief.startedAt),
      order: 1 + i,
      item: { kind: "debrief", debrief } as const,
    })),
    ...changes
      .filter((change) => inWindow(change.changedAt, plan))
      .map((change) => ({
        at: Date.parse(change.changedAt),
        order: 0,
        item: { kind: "change", change } as const,
      })),
  ];
  return items
    .sort(
      (a, b) =>
        b.at - a.at ||
        a.order - b.order ||
        (a.item.kind === "change" && b.item.kind === "change"
          ? sameInstant(a.item.change, b.item.change)
          : 0),
    )
    .map((entry) => entry.item);
}
