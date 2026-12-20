// What the account pages read (Phase 7 WP3): the list's rows, and one account's header, people,
// and timeline. Plain data, so the server can hand it to the client components and
// `GET /api/accounts/[id]/timeline` can send a page of the timeline as JSON.
import type { FieldValue, ProposalTypeV2 } from "@earshot/core";
import type { ProposalStatus } from "@earshot/events";
import type { TimelineSource } from "@earshot/understanding/timeline";

/** A deal field the header shows, now. */
export type DealField = "stage" | "amount" | "closeDate";
export const DEAL_FIELDS: readonly DealField[] = ["stage", "amount", "closeDate"];

/**
 * Where a value came from: the rep's approved proposal in a debrief, a change made in the CRM, or
 * the CRM as Earshot first read it, with no change recorded since.
 */
export type Provenance =
  | {
      readonly kind: "debrief";
      readonly sessionId: string;
      /** When the debrief was recorded. */
      readonly debriefAt: string;
      readonly proposalId: string;
    }
  | { readonly kind: "crm"; readonly changedAt: string }
  | { readonly kind: "mirror" };

/** One row of `/accounts`. */
export interface AccountRow {
  readonly id: string;
  readonly name: string;
  readonly domain: string | null;
  /** The current open deal (the one closing soonest), or null when none is open. */
  readonly deal: {
    readonly stage: string | null;
    readonly amount: number | null;
    readonly currency: string | null;
  } | null;
  /** When the viewer's latest debrief in the account was recorded. */
  readonly lastDebriefAt: string | null;
  /** How many of the viewer's debriefs have a turn in the account. */
  readonly debriefs: number;
  /** The latest of the last debrief and the last CRM change on the account's records. */
  readonly lastActivityAt: string | null;
}

export interface AccountList {
  /**
   * Most recent activity first; accounts with none after, by name. Every account the viewer has a
   * debrief in, and the rest by name up to the list's cap.
   */
  readonly accounts: readonly AccountRow[];
  /** How many companies the workspace holds. */
  readonly total: number;
  /** True when the workspace holds more companies than the list (`total` > its length). */
  readonly truncated: boolean;
}

/** A company the search past the list found (`GET /api/accounts?q=`). */
export interface AccountMatch {
  readonly id: string;
  readonly name: string;
  readonly domain: string | null;
}

/** What `GET /api/accounts?q=` answers. */
export interface AccountSearch {
  /** The workspace's companies that match, by name: at most the route's limit. */
  readonly accounts: readonly AccountMatch[];
  /** True when more companies match than it lists. */
  readonly more: boolean;
}

/** One change to a field, with where it came from. */
export interface FieldChangeView {
  readonly id: string;
  readonly old: FieldValue;
  readonly new: FieldValue;
  readonly changedAt: string;
  readonly provenance: Exclude<Provenance, { kind: "mirror" }>;
}

/** A deal field now, where its value came from, and its changes, newest first. */
export interface DealFieldView {
  readonly field: DealField;
  readonly value: FieldValue;
  readonly provenance: Provenance;
  readonly history: readonly FieldChangeView[];
}

export interface AccountDeal {
  readonly id: string;
  readonly name: string;
  readonly open: boolean;
  readonly currency: string | null;
  readonly fields: readonly DealFieldView[];
}

export interface AccountPerson {
  readonly id: string;
  readonly name: string;
  readonly title: string | null;
  /** The domain of their email address, never the address itself. */
  readonly emailDomain: string | null;
}

/** The account page's header. */
export interface AccountHeader {
  readonly id: string;
  readonly name: string;
  readonly domain: string | null;
  readonly industry: string | null;
  readonly city: string | null;
  /** Its deals, the current one first: open ones by close date, then closed ones, latest first. */
  readonly deals: readonly AccountDeal[];
}

/** A proposal a turn made, as the timeline shows it. */
export interface TimelineProposal {
  readonly proposalId: string;
  readonly type: ProposalTypeV2;
  readonly status: ProposalStatus;
  /** The record it's about, in words: "Acme Dynamics - Expansion", "a new record", or null. */
  readonly record: string | null;
  /** Its fields as the card would show them, reviewer's edits applied. */
  readonly fields: readonly { readonly name: string; readonly value: FieldValue }[];
}

/** A turn: one of the rep's final utterances, and the proposals it made. */
export interface TimelineTurn {
  /** The utterance's id: the reader's source id, and the element the citations scroll to. */
  readonly id: string;
  readonly text: string;
  readonly recordedAt: string;
  readonly proposals: readonly TimelineProposal[];
}

/** A debrief in the account's timeline: when, its recap's headline, and the account's turns. */
export interface TimelineDebrief {
  readonly sessionId: string;
  readonly startedAt: string;
  /**
   * True when the debrief was recorded on this account; false when only some of its turns are
   * about it (`focus` names where it was recorded, if anywhere).
   */
  readonly focused: boolean;
  readonly focus: string | null;
  /** The recap's headline, for a debrief recorded on the account. */
  readonly headline: string | null;
  readonly turns: readonly TimelineTurn[];
}

/** A change in the CRM to one of the account's records. */
export interface TimelineChange {
  readonly id: string;
  readonly entityId: string;
  readonly entityName: string;
  readonly entityKind: "company" | "contact" | "deal";
  readonly field: string;
  readonly old: FieldValue;
  readonly new: FieldValue;
  readonly changedAt: string;
  readonly currency: string | null;
  readonly provenance: Exclude<Provenance, { kind: "mirror" }>;
}

export type TimelineItem =
  | { readonly kind: "debrief"; readonly debrief: TimelineDebrief }
  | { readonly kind: "change"; readonly change: TimelineChange };

/** One page of the timeline: debriefs newest first, the CRM's changes between them. */
export interface TimelinePage {
  readonly items: readonly TimelineItem[];
  /** The cursor for the next older page, or null at the start of the account's history. */
  readonly older: string | null;
}

/** Everything the account page renders on the server. */
export interface AccountView {
  readonly account: AccountHeader;
  readonly people: readonly AccountPerson[];
  readonly timeline: TimelinePage;
  /** Every turn in the account, oldest first, for the reader. */
  readonly sources: readonly TimelineSource[];
  /** The instant the reader answers as of: now, or the newest turn's time if that's later. */
  readonly asOf: string;
  readonly loadedAt: string;
}
