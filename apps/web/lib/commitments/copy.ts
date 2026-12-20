// What the commitment ledger says (Phase 7 WP4): the page, its tabs and groups, a row's due date
// and owner, the actions and their messages, and the account page's section. Pure, so a node test
// covers the words.
import { daysBetween } from "./day";
import type { LedgerGroupKey, LedgerTab } from "./groups";
import { KEPT_RATE_DAYS, KEPT_RATE_MIN } from "./rates";
import type { CommitmentOwner, CommitmentStatus, KeptRateView } from "./types";

export const LEDGER_COPY = {
  title: "Commitments",
  description: "What you and your customers promised each other, from the debriefs you reviewed.",
  tabsLabel: "Whose commitments",
  emptyTitle: "Nothing promised yet",
  emptyMine:
    "When you accept a commitment you made in the inbox, it’s listed here with when it’s due.",
  emptyTheirs:
    "When you accept a commitment the customer made in the inbox, it’s listed here with when it’s due.",
  emptyAll: "When you accept a commitment in the inbox, it’s listed here with when it’s due.",
  emptyAccount: "No commitments on this account yet.",
  openInbox: "Open the inbox",
  allDoneTitle: "Everything’s done",
  allDoneDetail: "Nothing open here. Done holds what was kept, missed, or cancelled.",
  filteredTo: "Showing commitments on",
  showAll: "Show all",
  accountMissing: "That account isn’t in your workspace, so these are all your commitments.",
  truncated: "Showing your 1,000 newest commitments.",
  listLabel: "Commitments",
  heard: "What was said",
  heardShow: "Show what was said",
  heardHide: "Hide what was said",
  noTurn: "The words aren’t available.",
  unbacked: "Its proposal was undone or replaced in the inbox. Your status stays.",
  assumed: "Owner assumed",
  assumedHint: "The words didn’t say who promised. Confirm it’s yours, or move it to Theirs.",
  confirmMine: "It’s mine",
  confirmTheirs: "It’s theirs",
  more: "More",
  moveToTheirs: "Move to Theirs",
  moveToMine: "Move to Mine",
  keptRate: "Kept rate",
  notEnough: "Not enough yet",
  failed: "Couldn’t save that. Check your connection and try again.",
  undo: "Undo",
} as const;

export const TAB_WORDS: Readonly<Record<LedgerTab, string>> = {
  mine: "Mine",
  theirs: "Theirs",
  all: "All",
};

export const GROUP_WORDS: Readonly<Record<LedgerGroupKey, string>> = {
  overdue: "Overdue",
  thisWeek: "This week",
  later: "Later",
  noDate: "No date",
  done: "Done",
};

/** What a group's heading says under it, where it needs saying. */
export const GROUP_HINTS: Readonly<Partial<Record<LedgerGroupKey, string>>> = {
  thisWeek: "Due today or in the next 6 days.",
  done: "Kept, missed, or cancelled.",
};

export const STATUS_WORDS: Readonly<Record<CommitmentStatus, string>> = {
  open: "Open",
  kept: "Kept",
  missed: "Missed",
  cancelled: "Cancelled",
};

/** Whose it is, as a row says it. */
export const OWNER_WORDS: Readonly<Record<CommitmentOwner, string>> = {
  rep: "Yours",
  prospect: "Theirs",
};

/** A status action's button. */
export const ACTION_WORDS = {
  kept: "Mark kept",
  missed: "Missed",
  cancelled: "Cancel",
  open: "Reopen",
} as const satisfies Readonly<Record<CommitmentStatus, string>>;

const CHANGED: Readonly<Record<CommitmentStatus, string>> = {
  kept: "Marked kept",
  missed: "Marked missed",
  cancelled: "Cancelled",
  open: "Reopened",
};

/** A promise's words, cut to `max` characters for a message. */
export function clip(text: string, max = 80): string {
  const words = text.trim();
  return words.length <= max ? words : `${words.slice(0, max - 1).trimEnd()}…`;
}

/**
 * The message once a change is made: what was done, to which promise. An owner change that keeps
 * the owner confirms an assumed one.
 */
export function changedLine(
  change: { readonly status: CommitmentStatus } | { readonly owner: CommitmentOwner },
  before: { readonly owner: CommitmentOwner },
  text: string,
): string {
  const words =
    "owner" in change
      ? change.owner === before.owner
        ? `Confirmed as ${OWNER_WORDS[change.owner].toLowerCase()}`
        : `Moved to ${change.owner === "rep" ? "Mine" : "Theirs"}`
      : CHANGED[change.status];
  return `${words}: ${clip(text)}`;
}

const monthDay = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const monthDayYear = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/**
 * A due date in words, from today: "Fri, Dec 4" (with its year when it's not this year's) and how
 * far off it is ("today", "tomorrow", "in 3 days", "yesterday", "15 days ago").
 */
export function dueWords(dueDate: string, today: string): { absolute: string; relative: string } {
  const date = new Date(`${dueDate}T00:00:00Z`);
  const absolute = (dueDate.slice(0, 4) === today.slice(0, 4) ? monthDay : monthDayYear).format(
    date,
  );
  const days = daysBetween(today, dueDate);
  const relative =
    days === 0
      ? "today"
      : days === 1
        ? "tomorrow"
        : days === -1
          ? "yesterday"
          : days > 1
            ? `in ${days} days`
            : `${-days} days ago`;
  return { absolute, relative };
}

/** "67%", or null when there isn't enough yet. */
export function percentWords(rate: KeptRateView): string | null {
  return rate.rate === null ? null : `${Math.round(rate.rate * 100)}%`;
}

/** The line under a kept rate: its counts, or what it needs (its value says "Not enough yet"). */
export function rateDetail(rate: KeptRateView): string {
  const counted = rate.kept + rate.missed;
  if (rate.rate === null) {
    return counted === 0
      ? `It needs ${KEPT_RATE_MIN} kept or missed, due in the last ${KEPT_RATE_DAYS} days.`
      : `${counted} of the ${KEPT_RATE_MIN} kept or missed it needs, due in the last ${KEPT_RATE_DAYS} days.`;
  }
  return `${rate.kept} of ${counted} kept, due in the last ${KEPT_RATE_DAYS} days.`;
}

/** Whose rate it is. */
export const RATE_WHO: Readonly<Record<CommitmentOwner, string>> = {
  rep: "Your promises",
  prospect: "Their promises",
};

/** The account page's section. */
export const ACCOUNT_COMMITMENTS_COPY = {
  empty: "Nothing open on this account.",
  seeAll: "See all in Commitments",
  noDate: "No date",
} as const;

/** "3 open", for a count. */
export function openCount(count: number): string {
  return `${count} open`;
}
