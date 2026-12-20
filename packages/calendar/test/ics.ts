// Calendars for the tests, written as they arrive from Google, Outlook, and iCloud.

/** A calendar of `body`'s lines, CRLF-terminated. */
export function calendar(body: readonly string[], header: readonly string[] = []): string {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Earshot tests//EN",
    ...header,
    ...body,
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

export interface EventSpec {
  readonly uid: string;
  /** The DTSTART line's parameters and value, as `;TZID=…:20260302T090000` or `:2026…Z`. */
  readonly start: string;
  readonly end?: string;
  readonly summary?: string;
  readonly organizer?: string | null;
  readonly attendees?: readonly string[];
  readonly extra?: readonly string[];
}

/** One VEVENT. Attendees are addresses; the organizer defaults to the first of them. */
export function vevent(spec: EventSpec): string[] {
  const attendees = spec.attendees ?? ["ana@customer.example", "rep@seller.example"];
  const organizer = spec.organizer === undefined ? (attendees[1] ?? null) : spec.organizer;
  return [
    "BEGIN:VEVENT",
    `UID:${spec.uid}`,
    "DTSTAMP:20260301T000000Z",
    `DTSTART${spec.start}`,
    ...(spec.end ? [`DTEND${spec.end}`] : []),
    ...(spec.summary === undefined ? [`SUMMARY:${spec.uid}`] : [`SUMMARY:${spec.summary}`]),
    ...(organizer ? [`ORGANIZER;CN=Organizer:mailto:${organizer}`] : []),
    ...attendees.map((email) => `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${email}`),
    ...(spec.extra ?? []),
    "END:VEVENT",
  ];
}

/** America/New_York as Google writes it: open-ended rules from 1970. */
export const NEW_YORK = [
  "BEGIN:VTIMEZONE",
  "TZID:America/New_York",
  "X-LIC-LOCATION:America/New_York",
  "BEGIN:DAYLIGHT",
  "TZOFFSETFROM:-0500",
  "TZOFFSETTO:-0400",
  "TZNAME:EDT",
  "DTSTART:19700308T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
  "END:DAYLIGHT",
  "BEGIN:STANDARD",
  "TZOFFSETFROM:-0400",
  "TZOFFSETTO:-0500",
  "TZNAME:EST",
  "DTSTART:19701101T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
  "END:STANDARD",
  "END:VTIMEZONE",
];

/** The same zone as Outlook writes it: a Windows name, and rules from 1601. */
export const OUTLOOK_EASTERN = [
  "BEGIN:VTIMEZONE",
  "TZID:Eastern Standard Time",
  "BEGIN:STANDARD",
  "DTSTART:16010101T020000",
  "TZOFFSETFROM:-0400",
  "TZOFFSETTO:-0500",
  "RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=1SU;BYMONTH=11",
  "END:STANDARD",
  "BEGIN:DAYLIGHT",
  "DTSTART:16010101T020000",
  "TZOFFSETFROM:-0500",
  "TZOFFSETTO:-0400",
  "RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=2SU;BYMONTH=3",
  "END:DAYLIGHT",
  "END:VTIMEZONE",
];
