// The viewer's meetings, each linked to its account (Phase 7 WP5a, docs/adr/0060): the stored
// events of their calendars, read in their tenant transaction (a member's meetings are theirs
// alone), matched by @earshot/calendar's rule against the workspace's CRM mirror. The match is
// made as the meetings are read, never stored, so a contact or domain added to the CRM links
// meetings at once.
//
// Settings → Calendar lists them; WP5b's Today screen and /meetings/[id] read them here too.
import "server-only";
import {
  type AccountMatch,
  addressDomain,
  calendarAddress,
  isFreeMail,
  type MatchDirectory,
  type MeetingMatch,
  matchIndex,
  matchMeeting,
} from "@earshot/calendar";
import {
  calendarEventById,
  type StoredCalendarEvent,
  schema,
  upcomingCalendarEvents,
} from "@earshot/db";
import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { listAccounts, recordAccounts } from "../accounts/load";
import type { TenantTx } from "../auth/viewer";
import type { Meeting, MeetingAccount, MeetingPerson, MeetingReader } from "./types";

export type {
  Meeting,
  MeetingAccount,
  MeetingPerson,
  MeetingPersonKind,
  MeetingReader,
} from "./types";

/** The most contacts and companies one read considers: far more than a fortnight's meetings name. */
const DIRECTORY_LIMIT = 5_000;

/** Escapes LIKE's wildcards (backslash is Postgres's default escape). */
function likeLiteral(text: string): string {
  let out = "";
  for (const char of text)
    out += char === "\\" || char === "%" || char === "_" ? `\\${char}` : char;
  return out;
}

/** The addresses on the meetings: organizers and attendees, normalized, once each. */
function addressesOf(events: readonly StoredCalendarEvent[]): string[] {
  const found = new Set<string>();
  for (const event of events) {
    for (const person of [...(event.organizer ? [event.organizer] : []), ...event.attendees]) {
      const email = calendarAddress(person.email);
      if (email !== null) found.add(email);
    }
  }
  return [...found].sort();
}

/**
 * The domains a company's domain could be for these addresses to fall within it: each address's
 * domain and its parents, down to two labels (`a.b.acme.com`: itself, `b.acme.com`, `acme.com`).
 */
function candidateDomains(addresses: readonly string[]): string[] {
  const found = new Set<string>();
  for (const address of addresses) {
    const domain = addressDomain(address);
    if (isFreeMail(domain)) continue;
    let rest = domain;
    while (rest.indexOf(".") > 0) {
      found.add(rest);
      rest = rest.slice(rest.indexOf(".") + 1);
    }
  }
  return [...found].sort();
}

interface Directory {
  readonly directory: MatchDirectory;
  readonly names: ReadonlyMap<string, string>;
  readonly contacts: ReadonlyMap<string, NonNullable<MeetingPerson["contact"]>>;
}

/**
 * What the rule needs to match these meetings, read from the workspace's CRM mirror: the contacts
 * whose addresses are on them (with their accounts, by ADR 0058's records), and the companies
 * whose domains could hold the rest.
 */
async function directoryFor(
  tx: TenantTx,
  reader: MeetingReader,
  events: readonly StoredCalendarEvent[],
): Promise<Directory> {
  const { crmEntities } = schema;
  const inWorkspace = eq(crmEntities.workspaceId, reader.workspaceId);
  const addresses = addressesOf(events);
  const email = sql<string>`lower(${crmEntities.properties} ->> 'email')`;
  const contactRows =
    addresses.length === 0
      ? []
      : await tx
          .select({
            id: crmEntities.id,
            name: crmEntities.name,
            email,
            title: sql<string | null>`${crmEntities.properties} ->> 'title'`,
          })
          .from(crmEntities)
          .where(and(inWorkspace, eq(crmEntities.kind, "contact"), inArray(email, addresses)))
          .orderBy(asc(crmEntities.id))
          .limit(DIRECTORY_LIMIT);
  const contactAccounts = await recordAccounts(
    tx,
    reader,
    contactRows.map((row) => row.id),
  );

  // A superset by substring, in SQL; the rule's own normalization (`companyDomain`) decides.
  const domains = candidateDomains(addresses);
  const domain = sql<string | null>`${crmEntities.properties} ->> 'domain'`;
  const patterns: SQL[] = domains.map((candidate) => sql`${`%${likeLiteral(candidate)}%`}`);
  const companyRows =
    patterns.length === 0
      ? []
      : await tx
          .select({ id: crmEntities.id, name: crmEntities.name, domain })
          .from(crmEntities)
          .where(
            and(
              inWorkspace,
              eq(crmEntities.kind, "company"),
              sql`lower(${domain}) like any (array[${sql.join(patterns, sql`, `)}]::text[])`,
            ),
          )
          .orderBy(asc(crmEntities.id))
          .limit(DIRECTORY_LIMIT);

  const names = new Map<string, string>();
  for (const account of contactAccounts.values()) names.set(account.id, account.name);
  for (const company of companyRows) names.set(company.id, company.name);
  const contacts = new Map(
    contactRows.map((row) => [row.id, { id: row.id, name: row.name, title: row.title || null }]),
  );
  return {
    directory: {
      ownDomains: reader.memberAddresses.map((address) => addressDomain(address)),
      ownAddresses: reader.memberAddresses,
      contacts: contactRows.map((row) => ({
        id: row.id,
        email: row.email,
        accountId: contactAccounts.get(row.id)?.id ?? null,
      })),
      companies: companyRows.map((row) => ({ id: row.id, domain: row.domain })),
    },
    names,
    contacts,
  };
}

/**
 * Matches the meetings. A tie between accounts goes to the one with the viewer's most recent
 * debrief, so only then is the account list read for its debrief dates.
 */
async function matchAll(
  tx: TenantTx,
  reader: MeetingReader,
  events: readonly StoredCalendarEvent[],
  directory: MatchDirectory,
): Promise<MeetingMatch[]> {
  const index = matchIndex(directory);
  const matches = events.map((event) => matchMeeting(event, index));
  if (!matches.some((match) => match.needsTieBreak)) return matches;
  const { accounts } = await listAccounts(tx, reader);
  const tied = matchIndex({
    ...directory,
    lastDebriefAt: new Map(accounts.map((account) => [account.id, account.lastDebriefAt])),
  });
  return matches.map((match, i) => {
    const event = events[i];
    return match.needsTieBreak && event ? matchMeeting(event, tied) : match;
  });
}

function meetingOf(event: StoredCalendarEvent, match: MeetingMatch, found: Directory): Meeting {
  const account = (linked: AccountMatch): MeetingAccount[] => {
    const name = found.names.get(linked.accountId);
    return name === undefined ? [] : [{ id: linked.accountId, name, reason: linked.reason }];
  };
  return {
    id: event.id,
    title: event.title,
    startsAt: event.startsAt.toISOString(),
    endsAt: event.endsAt.toISOString(),
    timeZone: event.timeZone,
    location: event.location,
    account: match.account === null ? null : (account(match.account)[0] ?? null),
    alsoWith: match.alsoWith.flatMap(account),
    people: match.people.map((person) => {
      const contact =
        person.contactId === null ? null : (found.contacts.get(person.contactId) ?? null);
      return {
        email: person.email,
        name: contact?.name ?? person.name,
        organizer: person.organizer,
        kind: person.kind === "internal" ? "colleague" : person.kind,
        contact,
        accountId: person.accountId,
      };
    }),
  };
}

/**
 * The viewer's meetings that haven't ended by `from` and start before `to`, soonest first, at most
 * `limit` (up to 1,000), each with its account.
 */
export async function listUpcomingMeetings(
  tx: TenantTx,
  reader: MeetingReader,
  window: { readonly from: Date; readonly to: Date; readonly limit: number },
): Promise<Meeting[]> {
  const events = await upcomingCalendarEvents(tx, window);
  if (events.length === 0) return [];
  const found = await directoryFor(tx, reader, events);
  const matches = await matchAll(tx, reader, events, found.directory);
  return events.map((event, i) => {
    const match = matches[i];
    if (!match) throw new Error("a meeting lost its match");
    return meetingOf(event, match, found);
  });
}

/** One of the viewer's meetings by its id, with its account, or null: never another member's. */
export async function loadMeeting(
  tx: TenantTx,
  reader: MeetingReader,
  id: string,
): Promise<Meeting | null> {
  const event = await calendarEventById(tx, id);
  if (event === null || event.cancelled) return null;
  const found = await directoryFor(tx, reader, [event]);
  const [match] = await matchAll(tx, reader, [event], found.directory);
  return match ? meetingOf(event, match, found) : null;
}
