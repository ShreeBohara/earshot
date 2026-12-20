// The shapes of the viewer's meetings (./meetings.ts), shared with the pages and components that
// show them. No server code here: client components import these types.
import type { MatchReason } from "@earshot/calendar";

/** Who is reading, and the workspace's own addresses (`meetingReader`, ./reader.ts). */
export interface MeetingReader {
  readonly userId: string;
  readonly workspaceId: string;
  /** The workspace members' addresses: their domains are the workspace's own. */
  readonly memberAddresses: readonly string[];
}

/** An account a meeting is linked to, and why. */
export interface MeetingAccount {
  readonly id: string;
  readonly name: string;
  readonly reason: MatchReason;
}

/**
 * How the rule read a person: a colleague (at the workspace, never a customer), one of the CRM's
 * contacts, someone at an account's domain, or no one Earshot knows.
 */
export type MeetingPersonKind = "colleague" | "contact" | "domain" | "unmatched";

export interface MeetingPerson {
  readonly email: string;
  /** The CRM contact's name when they're one, else the calendar's name for them. */
  readonly name: string | null;
  readonly organizer: boolean;
  readonly kind: MeetingPersonKind;
  /** The CRM contact whose address this is, with their title. */
  readonly contact: {
    readonly id: string;
    readonly name: string;
    readonly title: string | null;
  } | null;
  /** The account they link the meeting to, if any. */
  readonly accountId: string | null;
}

export interface Meeting {
  /** The stored event's id: the same across syncs while the meeting stays in the calendar. */
  readonly id: string;
  readonly title: string;
  readonly startsAt: string;
  readonly endsAt: string;
  /** The zone the calendar gave its start in, if it named one. */
  readonly timeZone: string | null;
  readonly location: string | null;
  /** The meeting's account: null when no one on it links one ("No account matched"). */
  readonly account: MeetingAccount | null;
  /** Other accounts someone on it links, most people first. */
  readonly alsoWith: readonly MeetingAccount[];
  /** Everyone on the invitation, organizer first. */
  readonly people: readonly MeetingPerson[];
}
