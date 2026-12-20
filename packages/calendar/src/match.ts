// Which account a meeting is with (Phase 7 WP5a, docs/adr/0060). Pure: the caller reads the
// workspace's own domains and its CRM mirror's companies and contacts, and this decides.
//
// The rule, for each person on the invitation (the organizer and every attendee, once each):
//
//   1. Someone at the workspace itself is a colleague, never a customer, and links nothing: an
//      address of a member's, or any address at a member's own domain or a subdomain of one
//      (free-mail domains aren't anyone's own).
//   2. An address that is exactly a CRM contact's links the meeting to that contact's company
//      ("contact email"), whatever its domain, free-mail included. A contact of no company goes
//      on to rule 3.
//   3. Otherwise an address whose domain is a CRM company's domain, or a subdomain of it, links
//      the meeting to that company ("domain"); the most specific domain wins when several match.
//      Free-mail domains link nothing this way: gmail.com says nothing about where someone works.
//
// The meeting's account is the company with the most people linked to it; a tie goes to the
// company with the viewer's most recent debrief, then to the lowest id, so it is always the same
// one. The other linked companies are kept as "also with". No one linked: no account.
import { addressDomain, calendarAddress, companyDomain, domainName, withinDomain } from "./email";
import { isFreeMail } from "./freemail";
import type { CalendarPerson } from "./parse";

export type MatchReason = "contact_email" | "domain";

/** What the workspace and its CRM say about people and companies. */
export interface MatchDirectory {
  /** The domains of the workspace members' addresses. Free-mail ones are ignored. */
  readonly ownDomains: readonly string[];
  /** The members' own addresses, so a member on free mail is still a colleague. */
  readonly ownAddresses: readonly string[];
  /** CRM contacts: their record id, address, and their company's (account's) id, if any. */
  readonly contacts: readonly {
    readonly id: string;
    readonly email: string;
    readonly accountId: string | null;
  }[];
  /** CRM companies: their (account) id and domain, as the CRM holds it. */
  readonly companies: readonly { readonly id: string; readonly domain: string | null }[];
  /**
   * When the viewer's latest debrief on each account was recorded (ISO), for ties. Without it a
   * tie between companies is reported (`needsTieBreak`) and settled by id.
   */
  readonly lastDebriefAt?: ReadonlyMap<string, string | null>;
}

export type PersonKind = "internal" | "contact" | "domain" | "unmatched";

/** One person on the invitation, as the rule read them. */
export interface MatchedPerson {
  readonly email: string;
  readonly name: string | null;
  readonly organizer: boolean;
  readonly kind: PersonKind;
  /** The company they link the meeting to (for a contact, null if the contact has none). */
  readonly accountId: string | null;
  /** The CRM contact whose address this is. */
  readonly contactId: string | null;
}

export interface AccountMatch {
  readonly accountId: string;
  /** "contact_email" when any of its people is one of its contacts, else "domain". */
  readonly reason: MatchReason;
  /** Its people on the invitation, contacts first. */
  readonly attendees: readonly MatchedPerson[];
}

export interface MeetingMatch {
  /** The meeting's account, or null when no one on it links one. */
  readonly account: AccountMatch | null;
  /** The other companies someone on it links, most people first. */
  readonly alsoWith: readonly AccountMatch[];
  /** Everyone on the invitation, organizer first, in the calendar's order. */
  readonly people: readonly MatchedPerson[];
  /** True when the account was a tie that `lastDebriefAt` wasn't given to settle. */
  readonly needsTieBreak: boolean;
}

/** The directory, indexed for matching many meetings. Build it once per request. */
export interface MatchIndex {
  readonly ownDomains: readonly string[];
  readonly ownAddresses: ReadonlySet<string>;
  readonly contacts: ReadonlyMap<
    string,
    { readonly id: string; readonly accountId: string | null }
  >;
  /** Company domains, longest first, so the most specific matches first. */
  readonly companies: readonly { readonly id: string; readonly domain: string }[];
  readonly lastDebriefAt: ReadonlyMap<string, string | null> | null;
}

/** Indexes a directory: addresses and domains normalized, contacts by address. */
export function matchIndex(directory: MatchDirectory): MatchIndex {
  const ownDomains = [
    ...new Set(
      directory.ownDomains
        .map((domain) => domainName(domain.trim()))
        .filter((domain): domain is string => domain !== null && !isFreeMail(domain)),
    ),
  ];
  const ownAddresses = new Set(
    directory.ownAddresses
      .map((address) => calendarAddress(address))
      .filter((address): address is string => address !== null),
  );
  const contacts = new Map<string, { id: string; accountId: string | null }>();
  for (const contact of directory.contacts) {
    const email = calendarAddress(contact.email);
    // The first contact with an address keeps it: the caller lists them in a stable order.
    if (email !== null && !contacts.has(email)) {
      contacts.set(email, { id: contact.id, accountId: contact.accountId });
    }
  }
  const companies: { id: string; domain: string }[] = [];
  const domains = new Set<string>();
  for (const company of directory.companies) {
    const domain = companyDomain(company.domain);
    if (domain === null || domains.has(domain) || isFreeMail(domain)) continue;
    // A company at the workspace's own domain would make every colleague a customer.
    if (ownDomains.some((own) => withinDomain(domain, own))) continue;
    domains.add(domain);
    companies.push({ id: company.id, domain });
  }
  companies.sort((a, b) => b.domain.length - a.domain.length || (a.id < b.id ? -1 : 1));
  return {
    ownDomains,
    ownAddresses,
    contacts,
    companies,
    lastDebriefAt: directory.lastDebriefAt ?? null,
  };
}

function classify(index: MatchIndex, email: string): Omit<MatchedPerson, "name" | "organizer"> {
  const domain = addressDomain(email);
  if (index.ownAddresses.has(email) || index.ownDomains.some((own) => withinDomain(domain, own))) {
    return { email, kind: "internal", accountId: null, contactId: null };
  }
  const contact = index.contacts.get(email);
  if (contact !== undefined && contact.accountId !== null) {
    return { email, kind: "contact", accountId: contact.accountId, contactId: contact.id };
  }
  // A contact of no company still links one by their domain.
  if (!isFreeMail(domain)) {
    for (const company of index.companies) {
      if (withinDomain(domain, company.domain)) {
        return { email, kind: "domain", accountId: company.id, contactId: contact?.id ?? null };
      }
    }
  }
  return contact !== undefined
    ? { email, kind: "contact", accountId: null, contactId: contact.id }
    : { email, kind: "unmatched", accountId: null, contactId: null };
}

/** Matches one meeting's people to an account, by the rule at the top of this file. */
export function matchMeeting(
  meeting: {
    readonly organizer: CalendarPerson | null;
    readonly attendees: readonly CalendarPerson[];
  },
  index: MatchIndex,
): MeetingMatch {
  const people: MatchedPerson[] = [];
  const seen = new Set<string>();
  const everyone = [
    ...(meeting.organizer ? [{ ...meeting.organizer, organizer: true }] : []),
    ...meeting.attendees.map((attendee) => ({ ...attendee, organizer: false })),
  ];
  for (const entry of everyone) {
    const email = calendarAddress(entry.email);
    if (email === null || seen.has(email)) continue;
    seen.add(email);
    people.push({ ...classify(index, email), name: entry.name, organizer: entry.organizer });
  }

  const byAccount = new Map<string, MatchedPerson[]>();
  for (const found of people) {
    if (found.accountId === null || found.kind === "internal") continue;
    const list = byAccount.get(found.accountId);
    if (list) list.push(found);
    else byAccount.set(found.accountId, [found]);
  }
  const debriefAt = (id: string) => index.lastDebriefAt?.get(id) ?? null;
  const ranked = [...byAccount.entries()].sort(([idA, a], [idB, b]) => {
    if (a.length !== b.length) return b.length - a.length;
    const lastA = debriefAt(idA);
    const lastB = debriefAt(idB);
    if (lastA !== lastB) {
      if (lastA === null) return 1;
      if (lastB === null) return -1;
      return lastA < lastB ? 1 : -1;
    }
    return idA < idB ? -1 : idA > idB ? 1 : 0;
  });
  const matches: AccountMatch[] = ranked.map(([accountId, linked]) => ({
    accountId,
    reason: linked.some((found) => found.kind === "contact") ? "contact_email" : "domain",
    attendees: [...linked].sort(
      (a, b) => Number(b.kind === "contact") - Number(a.kind === "contact"),
    ),
  }));
  const [first, second] = ranked;
  const needsTieBreak =
    index.lastDebriefAt === null &&
    first !== undefined &&
    second !== undefined &&
    first[1].length === second[1].length;
  return { account: matches[0] ?? null, alsoWith: matches.slice(1), people, needsTieBreak };
}
