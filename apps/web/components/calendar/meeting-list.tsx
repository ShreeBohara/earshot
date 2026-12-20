"use client";

import Link from "next/link";
import { CALENDAR_COPY, reasonWords } from "@/lib/calendar/copy";
import { MeetingTime } from "./meeting-time";
import type { Meeting, MeetingAccount } from "./types";

const LINK =
  "inline-flex min-h-6 items-center rounded-sm font-medium underline underline-offset-4 outline-none hover:text-foreground focus-visible:focus-ring";

/** The people on a meeting its account matched by, by name: "Dana Lee and Preeya Nair". */
function matchedPeople(meeting: Meeting, account: MeetingAccount): string | null {
  const names = meeting.people
    .filter((person) => person.accountId === account.id && person.kind !== "colleague")
    .map((person) => person.name ?? person.email);
  if (names.length === 0) return null;
  if (names.length === 1) return names[0] ?? null;
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function MeetingRow({ meeting }: { meeting: Meeting }) {
  const account = meeting.account;
  const people = account === null ? null : matchedPeople(meeting, account);
  return (
    <li data-slot="meeting-row" className="grid gap-1 px-4 py-3">
      <p className="text-muted-foreground text-xs tabular-nums">
        <MeetingTime startsAt={meeting.startsAt} endsAt={meeting.endsAt} />
      </p>
      <p className="wrap-anywhere font-medium">{meeting.title}</p>
      {account === null ? (
        <p className="text-muted-foreground text-sm">{CALENDAR_COPY.noAccount}</p>
      ) : (
        <p className="text-pretty text-sm">
          <Link href={`/accounts/${account.id}`} className={LINK}>
            {account.name}
          </Link>
          <span className="text-muted-foreground">
            {" "}
            · {people === null ? "" : `${people}, `}
            {reasonWords(account.reason)}
          </span>
        </p>
      )}
      {meeting.alsoWith.length > 0 && (
        <p className="text-pretty text-muted-foreground text-sm">
          Also with{" "}
          {meeting.alsoWith.map((other, i) => (
            <span key={other.id}>
              {i > 0 ? ", " : ""}
              <Link href={`/accounts/${other.id}`} className={LINK}>
                {other.name}
              </Link>
            </span>
          ))}
        </p>
      )}
    </li>
  );
}

/**
 * The viewer's next meetings, soonest first, each with the account its attendees match, why, or
 * "No account matched".
 */
export function MeetingList({ meetings }: { meetings: readonly Meeting[] }) {
  if (meetings.length === 0) {
    return (
      <p className="rounded-xl border border-dashed p-6 text-center text-muted-foreground text-sm">
        {CALENDAR_COPY.noMeetings}
      </p>
    );
  }
  return (
    <ol
      aria-label={CALENDAR_COPY.meetingsTitle}
      className="divide-y rounded-xl border bg-card text-card-foreground"
    >
      {meetings.map((meeting) => (
        <MeetingRow key={meeting.id} meeting={meeting} />
      ))}
    </ol>
  );
}
