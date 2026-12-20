// A series that began long ago is moved forward to near the window before ical.js expands it
// (../src/parse.ts, fastForward), so its occurrences cost the same whenever it began. These tests
// check it finds the same meetings ical.js does walking every occurrence from the start.
import ICAL from "ical.js";
import { describe, expect, it } from "vitest";
import { calendarWindow, parseCalendar } from "../src/parse";
import { calendar, vevent } from "./ics";

const RULES = [
  "FREQ=DAILY",
  "FREQ=DAILY;INTERVAL=3",
  "FREQ=DAILY;BYDAY=MO,WE,FR",
  "FREQ=DAILY;INTERVAL=2;BYDAY=TU,SA;COUNT=900",
  "FREQ=DAILY;COUNT=1500",
  "FREQ=WEEKLY",
  "FREQ=WEEKLY;INTERVAL=3",
  "FREQ=WEEKLY;BYDAY=TU,TH;COUNT=400",
  "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU;WKST=SU;COUNT=300",
  "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=1200",
  "FREQ=MONTHLY",
  "FREQ=MONTHLY;BYDAY=-1FR",
  "FREQ=MONTHLY;BYMONTHDAY=31",
  "FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=70",
  "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=80",
  "FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=15;COUNT=50",
  "FREQ=MONTHLY;BYDAY=2TU;COUNT=70",
  "FREQ=MONTHLY;INTERVAL=3;BYDAY=1MO",
  "FREQ=YEARLY",
  "FREQ=YEARLY;BYMONTH=3;BYDAY=1MO",
  "FREQ=YEARLY;COUNT=20",
];
const STARTS = ["20190107T090000Z", "20200229T153000Z", "20210831T230000Z", "20230303T090000Z"];
const NOWS = ["2026-03-02T12:00:00Z", "2026-07-31T18:00:00Z", "2026-12-30T08:00:00Z"];

/** The series' starts in the window, by ical.js walking every occurrence from DTSTART. */
function walked(text: string, now: Date): string[] {
  const { from, to } = calendarWindow(now);
  const root = new ICAL.Component(ICAL.parse(text));
  const master = root.getFirstSubcomponent("vevent");
  if (master === null) throw new Error("no event");
  const dtstart = master.getFirstPropertyValue("dtstart");
  if (!(dtstart instanceof ICAL.Time)) throw new Error("no start");
  const expansion = new ICAL.RecurExpansion({ component: master, dtstart });
  const starts: string[] = [];
  for (let next = expansion.next(); next; next = expansion.next()) {
    const at = next.toJSDate();
    if (at >= to) break;
    if (at >= from) starts.push(at.toISOString());
  }
  return starts;
}

/**
 * The rule's first occurrence on or after `start`, as calendars write DTSTART: ical.js gives
 * DTSTART itself first, whether or not the rule has it, then the rule's own dates.
 */
function firstOccurrence(rule: string, start: string): string {
  const free = rule
    .split(";")
    .filter((part) => !part.startsWith("COUNT="))
    .join(";");
  const extended = `${start.slice(0, 4)}-${start.slice(4, 6)}-${start.slice(6, 8)}T${start.slice(9, 11)}:${start.slice(11, 13)}:${start.slice(13, 15)}Z`;
  const iterator = ICAL.Recur.fromString(free).iterator(ICAL.Time.fromDateTimeString(extended));
  iterator.next();
  const first = iterator.next();
  if (first === null) throw new Error(`no occurrence of ${rule}`);
  return first.toICALString();
}

function compare(rule: string, start: string, synchronized: boolean): number {
  const text = calendar([
    ...vevent({ uid: "series", start: `:${start}`, extra: [`RRULE:${rule}`] }),
  ]);
  for (const at of NOWS) {
    const now = new Date(at);
    const parsed = parseCalendar(text, { now });
    if (!parsed.ok) throw new Error(parsed.code);
    const label = `${rule} from ${start}, now ${at}`;
    // A start the rule doesn't have can't be moved forward with a count: walked, within its
    // share of the work, or else left out. Never read wrong.
    if (synchronized) expect(parsed.tooComplex, label).toBe(false);
    if (parsed.tooComplex) continue;
    expect(
      parsed.events.map((event) => event.startsAt.toISOString()),
      label,
    ).toEqual(walked(text, now));
  }
  return NOWS.length;
}

describe("a series that began long ago", () => {
  it("has the same meetings in the window as ical.js finds from its start", () => {
    let compared = 0;
    for (const rule of RULES) {
      for (const start of STARTS) compared += compare(rule, firstOccurrence(rule, start), true);
    }
    expect(compared).toBe(RULES.length * STARTS.length * NOWS.length);
  });

  it("has them too, or is left out, when it starts on a day its rule doesn't have", () => {
    for (const rule of RULES) {
      for (const start of STARTS) compare(rule, start, false);
    }
  });
});
