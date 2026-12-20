import { describe, expect, it } from "vitest";
import {
  CALENDAR_MAX_EVENTS,
  CALENDAR_STEP_BYTES,
  type CalendarEvent,
  calendarWindow,
  capCalendarEvents,
  cutCalendar,
  firstUpcoming,
  parseCalendar,
  parseCalendarStep,
  readCalendarCut,
} from "../src/parse";
import { prefilterCalendar } from "../src/prefilter";
import { calendar, NEW_YORK, OUTLOOK_EASTERN, vevent } from "./ics";
import { largeCalendar } from "./large";

// Monday 2 March 2026, noon UTC: the window runs from 1 March noon to 16 March noon. New York
// moves to daylight time on Sunday 8 March, inside it.
const NOW = new Date("2026-03-02T12:00:00Z");

function parse(text: string): CalendarEvent[] {
  const result = parseCalendar(text, { now: NOW });
  if (!result.ok) throw new Error(`parse failed: ${result.code}`);
  return [...result.events];
}

const starts = (events: readonly CalendarEvent[]) =>
  events.map((event) => event.startsAt.toISOString());

describe("calendarWindow", () => {
  it("runs from a day before now to 14 days after", () => {
    expect(calendarWindow(NOW)).toEqual({
      from: new Date("2026-03-01T12:00:00Z"),
      to: new Date("2026-03-16T12:00:00Z"),
    });
  });
});

describe("parseCalendar: the window", () => {
  it("keeps the meetings that start inside it, by start", () => {
    const events = parse(
      calendar([
        ...vevent({ uid: "before", start: ":20260301T110000Z", end: ":20260301T130000Z" }),
        ...vevent({ uid: "first", start: ":20260301T120000Z" }),
        ...vevent({ uid: "later", start: ":20260310T090000Z", end: ":20260310T093000Z" }),
        ...vevent({ uid: "last", start: ":20260316T115959Z" }),
        ...vevent({ uid: "after", start: ":20260316T120000Z" }),
        ...vevent({ uid: "last-year", start: ":20250305T090000Z" }),
      ]),
    );
    expect(events.map((event) => event.uid)).toEqual(["first", "later", "last"]);
    expect(events[1]).toEqual({
      uid: "later",
      recurrenceId: "",
      startsAt: new Date("2026-03-10T09:00:00Z"),
      endsAt: new Date("2026-03-10T09:30:00Z"),
      timeZone: "UTC",
      title: "later",
      location: null,
      organizer: { email: "rep@seller.example", name: "Organizer" },
      attendees: [{ email: "ana@customer.example", name: null }],
      cancelled: false,
    });
  });

  it("reads DURATION when there's no DTEND, and a zero length when there's neither", () => {
    const events = parse(
      calendar([
        ...vevent({ uid: "duration", start: ":20260303T090000Z", extra: ["DURATION:PT45M"] }),
        ...vevent({ uid: "instant", start: ":20260303T100000Z" }),
      ]),
    );
    expect(events.map((event) => event.endsAt.toISOString())).toEqual([
      "2026-03-03T09:45:00.000Z",
      "2026-03-03T10:00:00.000Z",
    ]);
  });
});

describe("parseCalendar: what is skipped", () => {
  it("skips all-day events, events with no one invited, and rooms", () => {
    const events = parse(
      calendar([
        ...vevent({ uid: "all-day", start: ";VALUE=DATE:20260304", end: ";VALUE=DATE:20260305" }),
        ...vevent({ uid: "all-day-bare", start: ":20260304" }),
        ...vevent({ uid: "alone", start: ":20260304T090000Z", attendees: [] }),
        ...vevent({
          uid: "organizer-only",
          start: ":20260304T100000Z",
          organizer: "rep@seller.example",
          attendees: ["rep@seller.example"],
        }),
        ...vevent({
          uid: "room-only",
          start: ":20260304T110000Z",
          attendees: [],
          organizer: "rep@seller.example",
          extra: ["ATTENDEE;CUTYPE=ROOM;CN=Room 4:mailto:room-4@seller.example"],
        }),
        ...vevent({ uid: "meeting", start: ":20260304T120000Z" }),
      ]),
    );
    expect(events.map((event) => event.uid)).toEqual(["meeting"]);
  });

  it("marks cancelled events, which never count toward the cap", () => {
    const events = parse(
      calendar([
        ...vevent({ uid: "cancelled", start: ":20260304T090000Z", extra: ["STATUS:CANCELLED"] }),
        ...vevent({ uid: "confirmed", start: ":20260304T100000Z", extra: ["STATUS:CONFIRMED"] }),
      ]),
    );
    expect(events.map((event) => [event.uid, event.cancelled])).toEqual([
      ["cancelled", true],
      ["confirmed", false],
    ]);
    expect(firstUpcoming(events, NOW)?.uid).toBe("confirmed");
  });
});

describe("parseCalendar: recurrence", () => {
  it("expands a weekly series, less its EXDATEs, with its changed occurrences", () => {
    const events = parse(
      calendar([
        ...vevent({
          uid: "weekly",
          start: ":20260202T150000Z",
          end: ":20260202T153000Z",
          summary: "Weekly sync",
          extra: ["RRULE:FREQ=WEEKLY;BYDAY=MO,TH", "EXDATE:20260305T150000Z"],
        }),
        // Monday 9 March moved to Tuesday, with a new title and a guest less.
        ...vevent({
          uid: "weekly",
          start: ":20260310T160000Z",
          end: ":20260310T163000Z",
          summary: "Weekly sync (moved)",
          attendees: ["ana@customer.example", "rep@seller.example", "bo@customer.example"],
          extra: ["RECURRENCE-ID:20260309T150000Z"],
        }),
        // Thursday 12 March cancelled.
        ...vevent({
          uid: "weekly",
          start: ":20260312T150000Z",
          extra: ["RECURRENCE-ID:20260312T150000Z", "STATUS:CANCELLED"],
        }),
      ]),
    );
    expect(
      events.map((event) => [
        event.startsAt.toISOString(),
        event.recurrenceId,
        event.title,
        event.cancelled,
      ]),
    ).toEqual([
      ["2026-03-02T15:00:00.000Z", "2026-03-02T15:00:00.000Z", "Weekly sync", false],
      ["2026-03-10T16:00:00.000Z", "2026-03-09T15:00:00.000Z", "Weekly sync (moved)", false],
      ["2026-03-12T15:00:00.000Z", "2026-03-12T15:00:00.000Z", "weekly", true],
    ]);
    expect(events[1]?.attendees.map((person) => person.email)).toEqual([
      "ana@customer.example",
      "bo@customer.example",
    ]);
  });

  it("brings in an occurrence moved into the window, and drops one moved out", () => {
    const events = parse(
      calendar([
        ...vevent({
          uid: "monthly",
          start: ":20260120T100000Z",
          extra: ["RRULE:FREQ=MONTHLY;BYMONTHDAY=20"],
        }),
        // 20 March, past the window, moved up to 13 March.
        ...vevent({
          uid: "monthly",
          start: ":20260313T100000Z",
          extra: ["RECURRENCE-ID:20260320T100000Z"],
        }),
        ...vevent({
          uid: "daily",
          start: ":20260301T130000Z",
          extra: ["RRULE:FREQ=DAILY;COUNT=3"],
        }),
        // 2 March, in the window, moved out to April.
        ...vevent({
          uid: "daily",
          start: ":20260401T130000Z",
          extra: ["RECURRENCE-ID:20260302T130000Z"],
        }),
      ]),
    );
    expect(events.map((event) => [event.uid, event.startsAt.toISOString()])).toEqual([
      ["daily", "2026-03-01T13:00:00.000Z"],
      ["daily", "2026-03-03T13:00:00.000Z"],
      ["monthly", "2026-03-13T10:00:00.000Z"],
    ]);
    expect(events[2]?.recurrenceId).toBe("2026-03-20T10:00:00.000Z");
  });

  it("adds RDATEs, and keeps a changed occurrence's series' guests when it lists none", () => {
    const events = parse(
      calendar([
        ...vevent({
          uid: "series",
          start: ":20260302T090000Z",
          extra: ["RRULE:FREQ=WEEKLY;COUNT=2", "RDATE:20260304T170000Z,20260305T170000Z"],
        }),
        "BEGIN:VEVENT",
        "UID:series",
        "RECURRENCE-ID:20260309T090000Z",
        "DTSTART:20260309T100000Z",
        "DTEND:20260309T110000Z",
        "END:VEVENT",
      ]),
    );
    expect(starts(events)).toEqual([
      "2026-03-02T09:00:00.000Z",
      "2026-03-04T17:00:00.000Z",
      "2026-03-05T17:00:00.000Z",
      "2026-03-09T10:00:00.000Z",
    ]);
    expect(events[3]?.title).toBe("series");
    expect(events[3]?.attendees).toEqual([{ email: "ana@customer.example", name: null }]);
  });

  it("reads an invitation to one occurrence of a series it doesn't hold", () => {
    const events = parse(
      calendar(
        vevent({
          uid: "someone-elses-series",
          start: ":20260305T140000Z",
          extra: ["RECURRENCE-ID:20260305T140000Z"],
        }),
      ),
    );
    expect(events.map((event) => [event.uid, event.recurrenceId])).toEqual([
      ["someone-elses-series", "2026-03-05T14:00:00.000Z"],
    ]);
  });

  it("drops a series whose UNTIL or COUNT ended before the window, before ical.js sees it", () => {
    const text = calendar([
      ...vevent({
        uid: "until",
        start: ":20250105T090000Z",
        extra: ["RRULE:FREQ=DAILY;UNTIL=20250301T000000Z"],
      }),
      ...vevent({
        uid: "count",
        start: ":20250105T090000Z",
        extra: ["RRULE:FREQ=WEEKLY;COUNT=10"],
      }),
      ...vevent({ uid: "open", start: ":20250105T090000Z", extra: ["RRULE:FREQ=WEEKLY;BYDAY=MO"] }),
      ...vevent({ uid: "future", start: ":20260401T090000Z", extra: ["RRULE:FREQ=DAILY"] }),
    ]);
    const window = calendarWindow(NOW);
    expect(
      prefilterCalendar(text, { from: window.from.getTime(), to: window.to.getTime() })?.events,
    ).toBe(1);
    expect(parse(text).map((event) => event.startsAt.toISOString())).toEqual([
      "2026-03-02T09:00:00.000Z",
      "2026-03-09T09:00:00.000Z",
      "2026-03-16T09:00:00.000Z",
    ]);
  });

  it.each([
    ["daily", "RRULE:FREQ=DAILY", 15],
    ["every weekday, daily", "RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR", 10],
    ["every weekday, weekly", "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", 10],
    // 9 and 11 March: the week of the 4th is an off week.
    ["every other week", "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE", 2],
    ["daily until a date", "RRULE:FREQ=DAILY;UNTIL=20260305T235959Z", 5],
  ])("expands a %s series that began years ago", (_, rule, count) => {
    // Monday 3 January 2022: a standup more than four years old.
    const events = parse(
      calendar(
        vevent({
          uid: "standup",
          start: ";TZID=America/New_York:20220103T093000",
          end: ";TZID=America/New_York:20220103T094500",
          extra: [rule, "EXDATE;TZID=America/New_York:20260304T093000"],
        }),
        NEW_YORK,
      ),
    );
    const dates = starts(events);
    expect(dates).not.toContain("2026-03-04T14:30:00.000Z");
    // Count the EXDATE back in where the rule would have produced 4 March.
    const fourth = rule.includes("INTERVAL=2") ? 0 : 1;
    expect(events.length + fourth).toBe(count);
    for (const event of events) {
      const date = event.startsAt;
      const local = date.getUTCHours() - (date < new Date("2026-03-08T07:00:00Z") ? 5 : 4);
      expect(local).toBe(9);
      expect(date.getUTCMinutes()).toBe(30);
    }
  });
});

describe("parseCalendar: time zones", () => {
  const series = (tzid: string) =>
    vevent({
      uid: `weekly-${tzid}`,
      start: `;TZID=${tzid}:20260202T090000`,
      end: `;TZID=${tzid}:20260202T100000`,
      extra: ["RRULE:FREQ=WEEKLY"],
    });
  // Monday 2 March is in standard time (UTC-5), Monday 9 March in daylight time (UTC-4): the
  // wall-clock time stays at nine, and the instant moves an hour.
  const expected = ["2026-03-02T14:00:00.000Z", "2026-03-09T13:00:00.000Z"];

  it("honours the calendar's VTIMEZONE across a daylight-saving change", () => {
    const events = parse(calendar(series("America/New_York"), NEW_YORK));
    expect(starts(events)).toEqual(expected);
    expect(events.map((event) => event.endsAt.getTime() - event.startsAt.getTime())).toEqual([
      3_600_000, 3_600_000,
    ]);
    expect(events[0]?.timeZone).toBe("America/New_York");
  });

  it("honours Outlook's VTIMEZONE with a Windows name and rules from 1601", () => {
    expect(starts(parse(calendar(series("Eastern Standard Time"), OUTLOOK_EASTERN)))).toEqual(
      expected,
    );
  });

  it("reads a TZID the calendar names without defining as an IANA zone", () => {
    expect(starts(parse(calendar(series("America/New_York"))))).toEqual(expected);
    expect(starts(parse(calendar(series("/mozilla.org/20050126_1/America/New_York"))))).toEqual(
      expected,
    );
  });

  it("reads floating times in the calendar's X-WR-TIMEZONE, or as UTC without one", () => {
    const floating = vevent({ uid: "floating", start: ":20260303T090000" });
    expect(starts(parse(calendar(floating, ["X-WR-TIMEZONE:Europe/Berlin"])))).toEqual([
      "2026-03-03T08:00:00.000Z",
    ]);
    expect(starts(parse(calendar(floating)))).toEqual(["2026-03-03T09:00:00.000Z"]);
  });

  it("reads an unknown TZID in the calendar's zone, else as UTC", () => {
    const unknown = vevent({ uid: "unknown", start: ";TZID=Mars/Olympus_Mons:20260303T090000" });
    expect(starts(parse(calendar(unknown, ["X-WR-TIMEZONE:Asia/Tokyo"])))).toEqual([
      "2026-03-03T00:00:00.000Z",
    ]);
    expect(starts(parse(calendar(unknown)))).toEqual(["2026-03-03T09:00:00.000Z"]);
  });

  it("reads a London series across Europe's change, from the runtime's zone data", () => {
    // Europe moves to summer time on Sunday 29 March: a later window.
    const later = parseCalendar(
      calendar(
        vevent({
          uid: "london",
          start: ";TZID=Europe/London:20260327T090000",
          extra: ["RRULE:FREQ=DAILY;COUNT=4"],
        }),
      ),
      { now: new Date("2026-03-27T00:00:00Z") },
    );
    if (!later.ok) throw new Error("parse failed");
    expect(starts(later.events)).toEqual([
      "2026-03-27T09:00:00.000Z",
      "2026-03-28T09:00:00.000Z",
      "2026-03-29T08:00:00.000Z",
      "2026-03-30T08:00:00.000Z",
    ]);
  });
});

describe("parseCalendar: text", () => {
  it("reads LF and CR line ends, folded lines, a byte-order mark, and escaped text", () => {
    const lines = [
      ...vevent({
        uid: "folded",
        start: ":20260303T090000Z",
        summary: "Quarterly review\\, part 1\\; draft",
        extra: ["LOCATION:Room 1\\nBuilding 2"],
      }),
    ];
    const crlf = calendar(lines);
    const folded = crlf.replace("SUMMARY:Quarterly review", "SUMMARY:Quarterly\r\n  review");
    for (const text of [
      crlf,
      crlf.replaceAll("\r\n", "\n"),
      crlf.replaceAll("\r\n", "\r"),
      folded,
      `\uFEFF${crlf}`,
    ]) {
      const [event] = parse(text);
      expect(event?.title).toBe("Quarterly review, part 1; draft");
      expect(event?.location).toBe("Room 1 Building 2");
    }
  });

  it("drops a name that only repeats the address, and keeps names as plain text", () => {
    const [event] = parse(
      calendar(
        vevent({
          uid: "names",
          start: ":20260303T090000Z",
          organizer: null,
          attendees: [],
          extra: [
            "ATTENDEE;CN=ana@customer.example:mailto:ana@customer.example",
            'ATTENDEE;CN="Bo, Jr.":MAILTO:Bo@Customer.Example',
            "ATTENDEE:urn:uuid:00000000-0000-0000-0000-000000000000",
          ],
        }),
      ),
    );
    expect(event?.organizer).toBeNull();
    expect(event?.attendees).toEqual([
      { email: "ana@customer.example", name: null },
      { email: "bo@customer.example", name: "Bo, Jr." },
    ]);
  });

  it("keeps one event per UID and occurrence", () => {
    const events = parse(
      calendar([
        ...vevent({ uid: "twice", start: ":20260303T090000Z" }),
        ...vevent({ uid: "twice", start: ":20260303T090000Z" }),
      ]),
    );
    expect(events).toHaveLength(1);
  });

  it("tells a calendar it can't read from text that isn't one", () => {
    expect(parseCalendar("<html>Sign in</html>", { now: NOW })).toEqual({
      ok: false,
      code: "not_calendar",
    });
  });

  it("leaves out an event ical.js refuses, and reads lines it would refuse without their parameters", () => {
    const result = parseCalendar(
      calendar([
        ...vevent({ uid: "broken", start: ":20260303T090000Z", extra: ["DURATION:P1X"] }),
        ...vevent({
          uid: "odd",
          start: ":20260304T090000Z",
          attendees: [],
          extra: [
            'ATTENDEE;CN="Ana Lima:mailto:ana@customer.example',
            "ATTENDEE;=x;CN=Bo;CUTYPE=INDIVIDUAL:mailto:bo@customer.example",
            'LOCATION;X-A="b"c:Room 1',
          ],
        }),
      ]),
      { now: NOW },
    );
    expect(result).toMatchObject({ ok: true, truncated: true, tooComplex: false });
    if (!result.ok) return;
    expect(result.events.map((event) => event.uid)).toEqual(["odd"]);
    expect(result.events[0]).toMatchObject({
      location: "Room 1",
      attendees: [{ email: "bo@customer.example", name: "Bo" }],
    });
  });

  it("never reads the lines it doesn't need: descriptions, alarms, or a line it can't parse", () => {
    const events = parse(
      calendar([
        ...vevent({
          uid: "busy",
          start: ":20260303T090000Z",
          extra: [
            "DESCRIPTION:Join the call\\nDial-in: +1 555 0100",
            "X-ALT-DESC;FMTTYPE=text/html:<p>Join</p>",
            "THIS LINE HAS NO COLON",
            "BEGIN:VALARM",
            "ACTION:DISPLAY",
            "TRIGGER:-PT15M",
            "END:VALARM",
          ],
        }),
      ]),
    );
    expect(events.map((event) => event.uid)).toEqual(["busy"]);
    const cut = cutCalendar(
      calendar([
        ...vevent({ uid: "busy", start: ":20260303T090000Z", extra: ["DESCRIPTION:secret"] }),
      ]),
      { now: NOW },
    );
    const kept = JSON.stringify(cut);
    expect(kept).not.toContain("DESCRIPTION");
    // A person's line keeps only the parameters the parser reads.
    expect(kept).toContain("ATTENDEE:mailto:ana@customer.example");
    expect(kept).not.toContain("PARTSTAT");
  });
});

describe("parsing in steps", () => {
  /** A sync's steps: cut the window, parse it a few units at a time, then cap. */
  function inSteps(text: string, now: Date, maxBytes: number) {
    const made = cutCalendar(text, { now });
    // As a sync keeps it between steps.
    const cut = readCalendarCut(JSON.parse(JSON.stringify(made)));
    if (cut === null) throw new Error("not a calendar");
    const found: CalendarEvent[] = [];
    let truncated = cut.truncated;
    let tooComplex = cut.tooComplex;
    let steps = 0;
    let spent = 0;
    for (let from: number | null = 0; from !== null; steps++) {
      const step = parseCalendarStep(cut, { now, from, spent, maxBytes });
      if (!step.ok) throw new Error(step.code);
      found.push(...step.events);
      truncated = truncated || step.truncated;
      tooComplex = tooComplex || step.tooComplex;
      spent = step.spent;
      from = step.next;
    }
    return {
      ...capCalendarEvents(found, truncated, tooComplex),
      steps,
      units: cut.units.length,
    };
  }

  it("finds what parsing in one go finds, a unit or many at a time", () => {
    const text = calendar(
      [
        ...vevent({
          uid: "weekly",
          start: ";TZID=America/New_York:20260105T090000",
          extra: ["RRULE:FREQ=WEEKLY;BYDAY=MO,TH", "EXDATE;TZID=America/New_York:20260305T090000"],
        }),
        ...vevent({ uid: "one-off", start: ":20260304T150000Z" }),
        // A changed occurrence far from its series in the file still goes with it.
        ...vevent({
          uid: "weekly",
          start: ";TZID=America/New_York:20260309T100000",
          extra: ["RECURRENCE-ID;TZID=America/New_York:20260309T090000"],
        }),
        ...vevent({ uid: "no-show", start: ":20260306T150000Z", attendees: [] }),
      ],
      NEW_YORK,
    );
    const whole = parseCalendar(text, { now: NOW });
    for (const maxBytes of [1, 1_000, 1_000_000]) {
      const stepped = inSteps(text, NOW, maxBytes);
      expect(stepped.events).toEqual(whole.ok ? whole.events : null);
      expect(stepped.truncated).toBe(false);
    }
    expect(inSteps(text, NOW, 1)).toMatchObject({ units: 3, steps: 3 });
    expect(inSteps(text, NOW, 1_000_000)).toMatchObject({ units: 3, steps: 1 });
  });

  it("reads the largest calendar the same way in steps of the sync's size", () => {
    const now = new Date("2026-11-18T15:00:00Z");
    const text = largeCalendar(now);
    const whole = parseCalendar(text, { now });
    if (!whole.ok) throw new Error(whole.code);
    const stepped = inSteps(text, now, CALENDAR_STEP_BYTES);
    expect(stepped.events).toEqual(whole.events);
    expect(stepped.truncated).toBe(false);
    expect(whole.truncated).toBe(false);
    expect(stepped.steps).toBeGreaterThan(1);
    expect(whole.events.length).toBeGreaterThan(300);
  });

  it("starts past the last unit with nothing to do, and reports what isn't a calendar", () => {
    const text = calendar([...vevent({ uid: "one", start: ":20260304T150000Z" })]);
    const cut = cutCalendar(text, { now: NOW });
    if (cut === null) throw new Error("not a calendar");
    expect(cut.units).toHaveLength(1);
    expect(parseCalendarStep(cut, { now: NOW, from: 1 })).toEqual({
      ok: true,
      events: [],
      truncated: false,
      tooComplex: false,
      next: null,
      spent: 0,
    });
    expect(cutCalendar("<html>", { now: NOW })).toBeNull();
  });

  it("reads back only a cut it wrote", () => {
    const cut = cutCalendar(
      calendar(
        [...vevent({ uid: "one", start: ";TZID=America/New_York:20260304T090000" })],
        NEW_YORK,
      ),
      { now: NOW },
    );
    const stored = JSON.parse(JSON.stringify(cut));
    expect(readCalendarCut(stored)).toEqual(cut);
    for (const bad of [
      null,
      "text",
      { ...stored, truncated: "no" },
      { ...stored, zones: "none" },
      { ...stored, zones: [{ tzid: 1, text: "" }] },
      { ...stored, zones: Array.from({ length: 17 }, () => stored.zones[0]) },
      { ...stored, units: [{ text: "x".repeat(200 * 1024), tzids: [] }] },
      { ...stored, units: [{ text: "", tzids: "America/New_York" }] },
      { ...stored, calendarZone: 7 },
    ]) {
      expect(readCalendarCut(bad)).toBeNull();
    }
  });

  it("keeps a floating time's calendar zone across steps", () => {
    const text = calendar(
      [...vevent({ uid: "berlin", start: ":20260304T090000" })],
      ["X-WR-TIMEZONE:Europe/Berlin"],
    );
    const stepped = inSteps(text, NOW, 1);
    expect(starts(stepped.events)).toEqual(["2026-03-04T08:00:00.000Z"]);
  });

  it("caps once at the end, each occurrence once", () => {
    const event = (uid: string, at: string, cancelled = false): CalendarEvent => ({
      uid,
      recurrenceId: "",
      startsAt: new Date(at),
      endsAt: new Date(at),
      timeZone: "UTC",
      title: uid,
      location: null,
      organizer: null,
      attendees: [{ email: "ana@customer.example", name: null }],
      cancelled,
    });
    const capped = capCalendarEvents([
      event("b", "2026-03-04T10:00:00Z"),
      event("a", "2026-03-04T10:00:00Z"),
      event("a", "2026-03-04T10:00:00Z"),
      event("c", "2026-03-03T10:00:00Z", true),
    ]);
    expect(capped.events.map((found) => found.uid)).toEqual(["c", "a", "b"]);
    expect(capped.truncated).toBe(false);
  });
});

describe("parseCalendar: the cap", () => {
  it(`keeps the first ${CALENDAR_MAX_EVENTS} meetings and says it stopped`, () => {
    const lines: string[] = [];
    for (let i = 0; i < 600; i++) {
      const minute = String(i % 60).padStart(2, "0");
      const hour = String(Math.floor(i / 60) + 8).padStart(2, "0");
      lines.push(...vevent({ uid: `m${i}`, start: `:20260303T${hour}${minute}00Z` }));
    }
    const result = parseCalendar(calendar(lines), { now: NOW });
    if (!result.ok) throw new Error("parse failed");
    expect(result.events).toHaveLength(CALENDAR_MAX_EVENTS);
    expect(result.truncated).toBe(true);
    expect(result.events.at(-1)?.uid).toBe("m499");
  });

  it("stops stepping through a series that never reaches the window", () => {
    const result = parseCalendar(
      calendar(
        vevent({ uid: "minutely", start: ":20260220T000000Z", extra: ["RRULE:FREQ=MINUTELY"] }),
      ),
      { now: NOW },
    );
    if (!result.ok) throw new Error("parse failed");
    expect(result.events).toEqual([]);
    expect(result.truncated).toBe(true);
  });
});
