// What the account pages say (Phase 7 WP3): the list, the header's values and where they came
// from, the timeline's proposals and CRM changes, and the reader's lines. Pure, so a node test
// covers the words and both pages share them.
import type { FieldValue, ProposalTypeV2 } from "@earshot/core";
import type { ProposalStatus } from "@earshot/events";
import { fieldLabel, PROPOSAL_TYPE_LABELS, spokenValue } from "@/lib/capture/copy";
import { DEAL_STAGE_LABELS } from "@/lib/inbox/copy";
import type { Provenance } from "./types";

export const ACCOUNTS_COPY = {
  title: "Accounts",
  description: "The companies in your CRM, with what your debriefs say about each.",
  searchLabel: "Search accounts",
  searchHint: "By name or domain. Results update as you type.",
  emptyTitle: "No accounts yet",
  emptyDetail:
    "Accounts are the companies in your CRM. Load the demo CRM with months of sample debriefs, or connect your CRM and debrief a call.",
  capture: "Debrief a call",
  moreMatches: "More companies that match",
  noDeal: "No open deal",
  never: "No debriefs yet",
} as const;

export const ACCOUNT_COPY = {
  notFound: "Earshot can’t find this account in your workspace.",
  deal: "Deal",
  noDeals: "No deals in the CRM for this account.",
  otherDeals: "Other deals",
  people: "People",
  noPeople: "No contacts in the CRM for this account.",
  timeline: "Timeline",
  timelineEmpty:
    "No debriefs on this account yet. Debrief a call about it, and its turns show up here.",
  loadOlder: "Load older",
  loadingOlder: "Loading older…",
  olderFailed: "Couldn’t load older debriefs. Try again.",
  commitments: "Commitments",
  commitmentsSlot:
    "What you and the customer promised each other, from your debriefs, will be listed here.",
  ask: "Ask about this account",
  askLabel: "Question",
  askHint: "Answers come only from your debriefs, each quoting the turns it rests on.",
  askButton: "Ask",
  noKey: "Add a model key in Settings → Keys to ask questions about this account.",
  noKeyLink: "Settings → Keys",
  keysUnavailable: "This browser can’t read the keys saved on this device.",
  readingKeys: "Reading this device’s keys…",
  derived: "Derived: computed from the quoted figures, which no turn states as one.",
  showTurn: "Show in timeline",
} as const;

/** What the reader says when the debriefs don't hold an answer the checks keep. */
export const NOT_IN_DEBRIEFS = "Earshot can’t find this in your debriefs.";

/** Letters and digits only, in lower case. */
function compact(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 65 && code <= 90) out += String.fromCharCode(code + 32);
    else if ((code >= 97 && code <= 122) || (code >= 48 && code <= 57)) out += text[i];
  }
  return out;
}

/** One character, tested alone: a letter or a digit in any script. */
const WORD_CHAR = /^[\p{L}\p{N}]$/u;

/** The first word of `text`, in lower case: its first run of letters and digits. */
function firstWord(text: string): string {
  let word = "";
  for (const char of text) {
    if (WORD_CHAR.test(char)) word += char.toLowerCase();
    else if (word !== "") break;
  }
  return word;
}

/** What tells whether a deal's stage closes it. */
export interface StageFacts {
  /** The stage's id as the mirror holds it. */
  readonly id: string | null;
  /** Its label, when the connection's cached schema lists the stage. */
  readonly label?: string | null;
  /** The CRM's own word, where its schema gives one (HubSpot's `metadata.isClosed`). */
  readonly closed?: boolean | undefined;
}

/**
 * Whether a deal's stage closes it, won or lost. The CRM's own word decides where its schema gives
 * one (HubSpot's `metadata.isClosed`). Otherwise the words do, the label and the id together: the
 * stage is closed when either, letters and digits only, starts with "closed" (HubSpot's `closedwon`,
 * "Closed lost", Twenty's `CLOSED_WON`), or when the label's first word is "won" or "lost" (Attio's
 * defaults, "Won 🎉" and "Lost"). Each character is read once; no backtracking pattern runs.
 *
 * Known limits: a stage that closes its deal under other words reads as open, such as a custom
 * "Signed", or Twenty's "Customer"; so does an opaque id that no schema lists. "Closing" and
 * "Wonderful" read as open, as they should.
 */
export function isClosedStage(stage: StageFacts): boolean {
  if (stage.closed !== undefined) return stage.closed;
  if (stage.id !== null && compact(stage.id).startsWith("closed")) return true;
  const label = stage.label ?? null;
  if (label === null) return false;
  if (compact(label).startsWith("closed")) return true;
  const word = firstWord(label);
  return word === "won" || word === "lost";
}

/** What the pages show for a stage whose id is opaque (a UUID or a number) and no schema lists. */
export const UNLISTED_STAGE = "A stage your CRM no longer lists";

/** A stage in words: the demo CRM's labels by id or by words, else the words, capitalized. */
export function stageWords(stage: string): string {
  const key = compact(stage);
  const label = DEAL_STAGE_LABELS[key];
  if (label) return label;
  const trimmed = stage.trim();
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

const dayFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/** A calendar day ("2027-01-04") as "Jan 4, 2027"; anything else as it is. */
function dayWords(value: string): string {
  const day = value.slice(0, 10);
  const date = new Date(`${day}T00:00:00Z`);
  return day.length === 10 && !Number.isNaN(date.getTime()) ? dayFormat.format(date) : value;
}

/** A CRM value as the account page shows it: stages in words, money, days with their year. */
export function valueWords(field: string, value: FieldValue, currency?: string | null): string {
  if (value === null || value === "") return "None";
  if (field === "stage" && typeof value === "string") return stageWords(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (field === "amount") return spokenValue("amount", value, currency ?? undefined);
  if (
    (field === "closeDate" || field === "dueDate" || field === "date") &&
    typeof value === "string"
  )
    return dayWords(value);
  if (field === "time") return spokenValue("time", value);
  return String(value);
}

/** A field's name in the header and the timeline: "Close date". */
export function fieldWords(field: string): string {
  return fieldLabel(field);
}

/** The words before a provenance's date ("from your debrief on"), or all of them ("from the CRM"). */
export function provenanceWords(provenance: Provenance): string {
  switch (provenance.kind) {
    case "debrief":
      return "from your debrief on";
    case "crm":
      return "changed in the CRM on";
    case "mirror":
      return "from the CRM";
  }
}

/** The instant a provenance's words end with, if any. */
export function provenanceAt(provenance: Provenance): string | null {
  switch (provenance.kind) {
    case "debrief":
      return provenance.debriefAt;
    case "crm":
      return provenance.changedAt;
    case "mirror":
      return null;
  }
}

/** How the timeline marks a proposal's review: a state pill's state and its words. */
export function reviewState(status: ProposalStatus): {
  readonly state: "proposed" | "synced" | "failed" | "neutral";
  readonly label: string;
  readonly decided: "pending" | "approved" | "rejected" | "replaced";
} {
  switch (status) {
    case "proposed":
      return { state: "proposed", label: "Pending review", decided: "pending" };
    case "approved":
      return { state: "synced", label: "Approved", decided: "approved" };
    case "edited":
      return { state: "synced", label: "Edited and approved", decided: "approved" };
    case "synced":
      return { state: "synced", label: "Approved and synced", decided: "approved" };
    case "failed":
      return { state: "failed", label: "Approved, didn’t sync", decided: "approved" };
    case "rejected":
      return { state: "neutral", label: "Rejected", decided: "rejected" };
    case "superseded":
      return { state: "neutral", label: "Replaced by a correction", decided: "replaced" };
  }
}

/** "Deal update for Acme Dynamics - Expansion", "Task", "Contact for a new record". */
export function proposalWords(type: ProposalTypeV2, record: string | null): string {
  const label = PROPOSAL_TYPE_LABELS[type];
  return record ? `${label} for ${record}` : label;
}

/** A CRM change in words, before its provenance: "Stage: Appointment scheduled → Contract sent". */
export function changeWords(change: {
  readonly entityName: string;
  readonly field: string;
  readonly old: FieldValue;
  readonly new: FieldValue;
  readonly currency: string | null;
}): string {
  if (change.field === "name") {
    return change.old === null
      ? `${change.entityName} added to the CRM`
      : `Renamed from ${valueWords("name", change.old)} to ${valueWords("name", change.new)}`;
  }
  const label = fieldWords(change.field);
  const from = valueWords(change.field, change.old, change.currency);
  const to = valueWords(change.field, change.new, change.currency);
  return change.old === null ? `${label} set to ${to}` : `${label}: ${from} → ${to}`;
}

/** "debrief" after 1, "debriefs" after any other count. */
export function debriefWord(count: number): string {
  return count === 1 ? "debrief" : "debriefs";
}

/** "Showing 3 of 60 accounts", for the search's live status. */
export function shownCount(shown: number, total: number): string {
  const noun = total === 1 ? "account" : "accounts";
  return shown === total
    ? `${total.toLocaleString("en-US")} ${noun}`
    : `Showing ${shown.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} ${noun}`;
}

/** The empty search's line. */
/** Where the search past the list stands (`GET /api/accounts?q=`), for the list's count. */
export type PastListSearch = "idle" | "searching" | "found" | "more" | "failed";

/**
 * The list's count when the workspace holds more companies than it lists (`total` of them): how
 * many it shows, and where the search past the list stands. Fixed words when that search fails;
 * the list's own matches stay.
 */
export function truncatedCount(shown: number, total: number, search: PastListSearch): string {
  const count = shownCount(shown, total);
  switch (search) {
    case "idle":
      return `${count}; search finds the rest.`;
    case "searching":
      return `${count}; searching the rest…`;
    case "found":
      return count;
    case "more":
      return `${count}. More match: narrow your search to see them.`;
    case "failed":
      return `${count}. Couldn’t search the rest; try again.`;
  }
}

export function noMatches(query: string): string {
  return `No account matches “${query.trim()}”.`;
}

/** The title of a debrief recorded on another record, which lends only its turns about this one. */
export function elsewhereTitle(focus: string | null): string {
  return focus ? `A debrief on ${focus}` : "A debrief on no account";
}

/** The line under that title. */
export const ELSEWHERE_NOTE = "Only its turns about this account are shown.";

/** "History (2)": a field's changes, behind a disclosure. */
export function historyLabel(count: number): string {
  return `History (${count})`;
}

/** The facts under an account's name: "acme-dynamics.example · Manufacturing · Columbus". */
export function accountFacts(account: {
  readonly domain: string | null;
  readonly industry?: string | null;
  readonly city?: string | null;
}): string {
  return [account.domain, account.industry, account.city].filter(Boolean).join(" · ");
}

/** A row's open deal in words: "Appointment scheduled · $6,000", or that there's none. */
export function openDealWords(
  deal: {
    readonly stage: string | null;
    readonly amount: number | null;
    readonly currency: string | null;
  } | null,
): string {
  if (!deal) return ACCOUNTS_COPY.noDeal;
  const parts = [
    deal.stage ? stageWords(deal.stage) : null,
    deal.amount === null ? null : valueWords("amount", deal.amount, deal.currency),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : "Open deal";
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** A formatter, made once per option set: in UTC for the server's render, else the viewer's zone. */
function formatter(options: Intl.DateTimeFormatOptions, utc: boolean): Intl.DateTimeFormat {
  const key = `${JSON.stringify(options)}|${utc}`;
  let format = formats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", utc ? { ...options, timeZone: "UTC" } : options);
    formats.set(key, format);
  }
  return format;
}

/** am and pm in lower case, with an ordinary space before them. */
function lowerHalf(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // Intl puts a narrow no-break space (U+202F) or a no-break space before AM and PM.
    out += code === 0x202f || code === 0xa0 ? " " : text[i];
  }
  return out.replace("AM", "am").replace("PM", "pm");
}

/** "Feb 23, 2027". */
export function dayLabel(iso: string, utc = false): string {
  return formatter({ month: "short", day: "numeric", year: "numeric" }, utc).format(new Date(iso));
}

/** "Feb 23, 2027, 2:10 pm". */
export function dayTimeLabel(iso: string, utc = false): string {
  const date = new Date(iso);
  return `${dayLabel(iso, utc)}, ${clockLabel(date.toISOString(), utc)}`;
}

/** "2:10 pm". */
export function clockLabel(iso: string, utc = false): string {
  return lowerHalf(formatter({ hour: "numeric", minute: "2-digit" }, utc).format(new Date(iso)));
}
