// Calendars written to cost the parser as much CPU as its caps allow (docs/adr/0060's hostile
// cases): each fills the 2 MB a fetch takes with one way of making ical.js work hard. The tests
// check each is parsed or refused within its work budget; scripts/bench.ts times them against the
// largest real calendar.
import { CALENDAR_MAX_BYTES } from "../src/fetch";
import { MAX_ZONE_SOURCE_BYTES } from "../src/prefilter";
import { fold, utc, wall } from "./large";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const TAIL = "END:VCALENDAR\r\n";

function head(extra: readonly string[] = []): string[] {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Earshot hostile//EN", ...extra];
}

/** Fills a calendar with `make(i)`'s lines until the next would pass `maxBytes`. */
function fill(
  lines: string[],
  make: (i: number) => readonly string[],
  maxBytes = CALENDAR_MAX_BYTES - 1024,
  most = Number.POSITIVE_INFINITY,
): string {
  let size = lines.join("\r\n").length + TAIL.length + 4;
  for (let i = 0; i < most; i++) {
    const next = make(i);
    const length = next.join("\r\n").length + 2;
    if (size + length > maxBytes) break;
    lines.push(...next);
    size += length;
  }
  return `${lines.join("\r\n")}\r\n${TAIL}`;
}

function meeting(uid: string, start: string, lines: readonly string[], people = 2): string[] {
  const attendees: string[] = [];
  for (let i = 0; i < people; i++) {
    attendees.push(`ATTENDEE;CN=Person ${i};PARTSTAT=ACCEPTED:mailto:person.${i}@customer.example`);
  }
  return [
    "BEGIN:VEVENT",
    `UID:${uid}`,
    "DTSTAMP:20260101T000000Z",
    `DTSTART${start}`,
    ...lines,
    `SUMMARY:${uid}`,
    "ORGANIZER:mailto:rep@seller.example",
    ...attendees,
    "END:VEVENT",
  ];
}

/** America/New_York, as Google writes it. */
const NEW_YORK = [
  "BEGIN:VTIMEZONE",
  "TZID:America/New_York",
  "BEGIN:DAYLIGHT",
  "TZOFFSETFROM:-0500",
  "TZOFFSETTO:-0400",
  "DTSTART:19700308T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
  "END:DAYLIGHT",
  "BEGIN:STANDARD",
  "TZOFFSETFROM:-0400",
  "TZOFFSETTO:-0500",
  "DTSTART:19701101T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
  "END:STANDARD",
  "END:VTIMEZONE",
];

/**
 * Rules the whitelist (../src/rrule.ts) accepts but ical.js works hard on: impossible dates it
 * searches for, and counts from a start centuries back that it would walk to the window.
 */
export const COSTLY_RULES: readonly (readonly [string, string])[] = [
  ["00010101T093000", "FREQ=DAILY;INTERVAL=1000;BYDAY=MO;COUNT=900000"],
  ["20200101T093000", "FREQ=MONTHLY;BYMONTH=2;BYMONTHDAY=30"],
  ["10000101T093000", "FREQ=YEARLY;BYDAY=20MO;COUNT=900000"],
  [
    "10000101T093000",
    "FREQ=MONTHLY;BYMONTHDAY=1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31;COUNT=900000",
  ],
  ["10000103T093000", "FREQ=WEEKLY;BYDAY=TU,TH;COUNT=900000"],
  ["10000131T093000", "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=100000"],
  ["20200101T093000", "FREQ=YEARLY;BYMONTH=4;BYDAY=1MO;BYMONTHDAY=15,16,17,18,19,20,21"],
];

/** Thousands of series with costly rules, in a defined time zone. */
export function hostileRules(_now: Date): string {
  return fill(head(NEW_YORK), (i) => {
    const [start, rule] = COSTLY_RULES[i % COSTLY_RULES.length] ?? COSTLY_RULES[0] ?? ["", ""];
    return meeting(`rule-${i}`, `;TZID=America/New_York:${start}`, [`RRULE:${rule}`]);
  });
}

/**
 * Time zones as large and as busy as the prefilter reads: every-minute rules, a hundred parts,
 * rules that end long after the window or after a million years, and hundreds of onsets, each
 * zone just under the size the prefilter rebuilds; then more of them than it keeps, and one far
 * larger. Each is named by a meeting in the window and a series.
 */
export function hostileZones(now: Date): string {
  const year = new Date(now).getUTCFullYear();
  const zones: string[] = [];
  const events: string[] = [];
  for (let z = 0; z < 40; z++) {
    const big = z === 39;
    const tzid = `Hostile/Zone ${z}`;
    const parts: string[] = [];
    parts.push(
      "BEGIN:STANDARD",
      "DTSTART:19700101T000000",
      "TZOFFSETFROM:+0100",
      "TZOFFSETTO:+0000",
      "RRULE:FREQ=MINUTELY",
      "END:STANDARD",
    );
    for (let p = 0; p < (big ? 400 : 88); p++) {
      const kind = p % 2 === 0 ? "DAYLIGHT" : "STANDARD";
      const month = 1 + (p % 12);
      const rule =
        p % 3 === 0
          ? `RRULE:FREQ=YEARLY;BYMONTH=${month};BYDAY=${1 + (p % 4)}SU;UNTIL=99991231T000000Z`
          : p % 3 === 1
            ? `RRULE:FREQ=YEARLY;BYMONTH=${month};BYMONTHDAY=${1 + (p % 28)};COUNT=999999`
            : `RRULE:FREQ=YEARLY;BYMONTH=${month};BYDAY=-1SU`;
      parts.push(
        `BEGIN:${kind}`,
        `DTSTART:${1600 + p}0101T020000`,
        `TZOFFSETFROM:${p % 2 === 0 ? "+0000" : "+0100"}`,
        `TZOFFSETTO:${p % 2 === 0 ? "+0100" : "+0000"}`,
        rule,
        `END:${kind}`,
      );
    }
    const onsets: string[] = [];
    for (let d = 0; d < (big ? 1000 : 150); d++) {
      onsets.push(
        `${year + (d % 3)}${String(1 + (d % 12)).padStart(2, "0")}${String(1 + (d % 28)).padStart(2, "0")}T020000`,
      );
    }
    parts.push(
      "BEGIN:DAYLIGHT",
      `DTSTART:${year}0101T020000`,
      "TZOFFSETFROM:+0000",
      "TZOFFSETTO:+0100",
      fold(`RDATE:${onsets.join(",")}`),
      "END:DAYLIGHT",
    );
    const zone = ["BEGIN:VTIMEZONE", `TZID:${tzid}`, ...parts, "END:VTIMEZONE"];
    const size = zone.join("\r\n").length;
    if (!big && (size > MAX_ZONE_SOURCE_BYTES || size < MAX_ZONE_SOURCE_BYTES - 1024)) {
      throw new Error(`A hostile zone is ${size} bytes, not just under the cap`);
    }
    zones.push(...zone);
    const start = now.getTime() + (z % 14) * DAY_MS + HOUR_MS;
    events.push(
      ...meeting(`zone-${z}`, `;TZID=${tzid}:${wall(start)}`, [
        `DTEND;TZID=${tzid}:${wall(start + HOUR_MS)}`,
      ]),
      ...meeting(`zone-series-${z}`, `;TZID=${tzid}:${wall(start - 400 * DAY_MS)}`, [
        "RRULE:FREQ=DAILY",
      ]),
    );
  }
  return fill(head([...zones, ...events]), () => []);
}

/** As many one-off meetings in the window as the prefilter keeps, each with a crowd. */
export function hostileFlood(now: Date, people = 2): string {
  return fill(head(), (i) => {
    const start = now.getTime() + (i % (14 * 24)) * HOUR_MS;
    return meeting(`flood-${i}`, `:${utc(start)}`, [`DTEND:${utc(start + HOUR_MS)}`], people);
  });
}

/** Series whose changed occurrences fill a unit: hundreds of overrides each, in the window. */
export function hostileUnits(now: Date): string {
  const day = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  return fill(head(), (i) => {
    const uid = `unit-${i}`;
    const lines = meeting(uid, `:${utc(day - 30 * DAY_MS + HOUR_MS)}`, ["RRULE:FREQ=DAILY"]);
    for (let k = 0; k < 400; k++) {
      const original = day - DAY_MS + k * 3 * 60_000;
      lines.push(
        ...meeting(uid, `:${utc(original + 60_000)}`, [
          `RECURRENCE-ID:${utc(original)}`,
          `DTEND:${utc(original + HOUR_MS)}`,
        ]),
      );
    }
    return lines;
  });
}

/** Series with thousands of EXDATE and RDATE dates, near and far from the window. */
export function hostileDates(now: Date): string {
  const day = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  return fill(head(), (i) => {
    const exdates: string[] = [];
    const rdates: string[] = [];
    for (let k = 0; k < 1500; k++) {
      exdates.push(utc(day + HOUR_MS - (k % 40) * DAY_MS - Math.floor(k / 40) * 7 * DAY_MS));
      rdates.push(utc(day + (k % 300) * HOUR_MS + i * 60_000));
    }
    return meeting(`dates-${i}`, `:${utc(day - 1000 * DAY_MS + HOUR_MS)}`, [
      "RRULE:FREQ=DAILY",
      fold(`EXDATE:${exdates.join(",")}`),
      fold(`RDATE:${rdates.join(",")}`),
    ]);
  });
}

/** Meetings of thousands of tiny lines each: properties, folds, and lines without a name. */
export function hostileLines(now: Date): string {
  const day = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  return fill(head(), (i) => {
    const tiny: string[] = [];
    for (let k = 0; k < 2000; k++) tiny.push(k % 3 === 0 ? "X:1" : k % 3 === 1 ? " a" : "A");
    return meeting(`lines-${i}`, `:${utc(day + (i % 300) * HOUR_MS)}`, tiny);
  });
}

/** Tens of thousands of tiny events, years before the window: each one begun and read. */
export function hostileFar(_now: Date): string {
  return fill(head(), (i) => [
    "BEGIN:VEVENT",
    `UID:f${i}`,
    `DTSTART:2010${String(1 + (i % 12)).padStart(2, "0")}01T100000Z`,
    "END:VEVENT",
  ]);
}

/** Events of thousands of lines the first pass reads: starts, ends, rules, and empty alarms. */
export function hostileRepeats(_now: Date): string {
  return fill(head(), (i) => {
    const lines: string[] = [];
    for (let k = 0; k < 1000; k++) {
      lines.push(
        k % 4 === 0
          ? "DTSTART:20100101T100000Z"
          : k % 4 === 1
            ? "DTEND:20100101T110000Z"
            : k % 4 === 2
              ? "RRULE:FREQ=DAILY;COUNT=2"
              : "BEGIN:VALARM",
      );
    }
    return meeting(`repeats-${i}`, ":20100101T100000Z", lines);
  });
}

/** One EXDATE list as long as the file: empty dates, and dates years from the window. */
export function hostileList(_now: Date): string {
  const items = Array.from({ length: 120_000 }, (_, k) => (k % 2 === 0 ? "" : "20100101T100000Z"));
  const lines = meeting("list", ":20100101T100000Z", [
    "RRULE:FREQ=DAILY",
    fold(`EXDATE:${items.join(",")}`),
  ]);
  return fill(head(), (i) => (i === 0 ? lines : []), CALENDAR_MAX_BYTES, 1);
}

export const HOSTILE: Readonly<Record<string, (now: Date) => string>> = {
  rules: hostileRules,
  zones: hostileZones,
  flood: (now) => hostileFlood(now),
  crowd: (now) => hostileFlood(now, 120),
  units: hostileUnits,
  dates: hostileDates,
  lines: hostileLines,
  far: hostileFar,
  repeats: hostileRepeats,
  list: hostileList,
};
