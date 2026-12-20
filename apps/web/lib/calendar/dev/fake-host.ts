// Development only: a fake calendar host for names under `.example`, which are reserved and never
// resolve (RFC 2606). Settings → Calendar's end-to-end tests add and remove addresses against it,
// and a developer can try the page with no calendar. Its answers depend on the path's last part:
//
//   …/missing.ics   404, which Settings → Calendar shows as "The address answered with an error
//                   (404)."
//   …/page.html     an HTML page, which isn't a calendar
//   anything else   a calendar with two meetings, both relative to now: a Globelex Systems
//                   contract review tomorrow at 15:00 UTC, and an Atlas Freight check-in, weekly
//                   from the day after
//
// Its PRODID carries the marker scripts/check-worker-bundle.mjs looks for.
const PRODID = "-//Earshot//earshot.fake-calendar//EN";
const DAY_MS = 86_400_000;

/** True for names this host answers: under the reserved `.example` top-level domain. */
export function isFakeCalendarHost(hostname: string): boolean {
  const name = hostname.toLowerCase();
  return name === "example" || name.endsWith(".example");
}

function stamp(date: Date): string {
  const iso = date.toISOString();
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}00Z`;
}

/** Midnight UTC `days` days from now. */
function day(now: Date, days: number): Date {
  return new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS + days * DAY_MS);
}

/** The fake host's calendar, as of `now`. */
export function fakeCalendar(now: Date): string {
  const review = new Date(day(now, 1).getTime() + 15 * 3_600_000);
  const checkIn = new Date(day(now, 2).getTime() + 16 * 3_600_000);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${PRODID}`,
    "BEGIN:VEVENT",
    "UID:fake-globelex-review@calendar.example",
    `DTSTAMP:${stamp(now)}`,
    `DTSTART:${stamp(review)}`,
    `DTEND:${stamp(new Date(review.getTime() + 45 * 60_000))}`,
    "SUMMARY:Globelex Systems: contract review",
    "ORGANIZER;CN=Thomas Berg:mailto:thomas.berg@globelex-systems.example",
    "ATTENDEE;CN=Thomas Berg:mailto:thomas.berg@globelex-systems.example",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:fake-atlas-check-in@calendar.example",
    `DTSTAMP:${stamp(now)}`,
    `DTSTART:${stamp(checkIn)}`,
    `DTEND:${stamp(new Date(checkIn.getTime() + 30 * 60_000))}`,
    "RRULE:FREQ=WEEKLY;COUNT=4",
    "SUMMARY:Atlas Freight check-in",
    "ORGANIZER;CN=Signe Lindqvist:mailto:signe.lindqvist@atlas-freight.example",
    "ATTENDEE;CN=Signe Lindqvist:mailto:signe.lindqvist@atlas-freight.example",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ];
  return lines.join("\r\n");
}

/** Answers one request to a fake calendar address. */
export async function answerFakeCalendar(request: Request, now = new Date()): Promise<Response> {
  const path = new URL(request.url).pathname;
  const last = path.slice(path.lastIndexOf("/") + 1);
  if (last === "missing.ics") return new Response("Not found", { status: 404 });
  if (last === "page.html") {
    return new Response("<!doctype html><title>Calendar</title>", {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
  return new Response(fakeCalendar(now), {
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      etag: `"fake-${stamp(day(now, 0))}"`,
    },
  });
}
