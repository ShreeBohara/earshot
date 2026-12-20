// The hostile calendars (./hostile.ts) are each read within the budgets that bound the parser's
// CPU: the prefilter's work, a parse in one go, each step of a sync, and a sync's steps together.
// The budgets count work in units measured against CPU time; scripts/bench.ts times the same
// calendars against the largest real one (docs/adr/0060 has the numbers).
import { describe, expect, it } from "vitest";
import { lastWorkSpent } from "../src/limits";
import {
  CALENDAR_MAX_WORK,
  CALENDAR_STEP_WORK,
  CALENDAR_SYNC_WORK,
  calendarWindow,
  capCalendarEvents,
  cutCalendar,
  parseCalendar,
  parseCalendarStep,
  readCalendarCut,
} from "../src/parse";
import { PREFILTER_MAX_WORK, prefilterCalendar } from "../src/prefilter";
import { COSTLY_RULES, HOSTILE } from "./hostile";
import { calendar, vevent } from "./ics";
import { largeCalendar } from "./large";

const NOW = new Date("2026-03-02T12:00:00Z");
/** A charge is made before the work it pays for, so one can pass a budget by this much at most. */
const LAST_CHARGE = 200;

function prefilter(text: string, now = NOW) {
  const window = calendarWindow(now);
  const result = prefilterCalendar(text, { from: window.from.getTime(), to: window.to.getTime() });
  if (result === null) throw new Error("not a calendar");
  return result;
}

/** A sync's steps, as the edge Worker runs them: the work of each, and of them all. */
function sync(text: string, now = NOW) {
  const made = cutCalendar(text, { now });
  const cut = readCalendarCut(JSON.parse(JSON.stringify(made)));
  if (cut === null) throw new Error("not a calendar");
  const found = [];
  let truncated = cut.truncated;
  let tooComplex = cut.tooComplex;
  let spent = 0;
  let steps = 0;
  let longest = 0;
  for (let from: number | null = 0; from !== null; steps++) {
    const step = parseCalendarStep(cut, { now, from, spent });
    if (!step.ok) throw new Error(step.code);
    longest = Math.max(longest, step.spent - spent);
    found.push(...step.events);
    truncated ||= step.truncated;
    tooComplex ||= step.tooComplex;
    spent = step.spent;
    from = step.next;
    if (steps > cut.units.length) throw new Error("the sync didn't end");
  }
  return { ...capCalendarEvents(found, truncated, tooComplex), spent, steps, longest };
}

describe.each(Object.entries(HOSTILE))("the hostile calendar '%s'", (_name, make) => {
  const text = make(NOW);

  it("is cut within the prefilter's work", () => {
    expect(prefilter(text).work).toBeLessThanOrEqual(PREFILTER_MAX_WORK + LAST_CHARGE);
  });

  it("is parsed in one go within its work, with what it read", () => {
    const result = parseCalendar(text, { now: NOW });
    expect(result.ok).toBe(true);
    expect(lastWorkSpent()).toBeLessThanOrEqual(CALENDAR_MAX_WORK + LAST_CHARGE);
  });

  it("is synced in steps, each within a step's work, all within a sync's", () => {
    const result = sync(text);
    expect(result.ok).toBe(true);
    expect(result.longest).toBeLessThanOrEqual(CALENDAR_STEP_WORK + LAST_CHARGE);
    expect(result.spent).toBeLessThanOrEqual(CALENDAR_SYNC_WORK + LAST_CHARGE);
  });
});

describe("hostile calendars: what's left out", () => {
  it("leaves out the costly series, and says why", () => {
    const result = parseCalendar(HOSTILE.rules?.(NOW) ?? "", { now: NOW });
    expect(result).toMatchObject({ ok: true, truncated: true, tooComplex: true });
  });

  it("keeps no more than a few changes of any zone, and no zone ruled more than yearly", () => {
    const cut = prefilter(HOSTILE.zones?.(NOW) ?? "");
    expect(cut.zones.length).toBeGreaterThan(0);
    for (const zone of cut.zones) {
      expect(zone.text).not.toContain("MINUTELY");
      expect(zone.text.length).toBeLessThan(2_048);
    }
  });

  it("reads none of the meetings far from the window", () => {
    expect(parseCalendar(HOSTILE.far?.(NOW) ?? "", { now: NOW })).toMatchObject({
      ok: true,
      events: [],
    });
  });

  it("leaves out a series repeated more often than daily, unexpanded, as too complex", () => {
    for (const freq of ["SECONDLY", "MINUTELY", "HOURLY"]) {
      const result = parseCalendar(
        calendar([
          ...vevent({ uid: "fast", start: ":20100101T090000Z", extra: [`RRULE:FREQ=${freq}`] }),
          ...vevent({ uid: "fine", start: ":20260303T090000Z" }),
        ]),
        { now: NOW },
      );
      expect(result).toMatchObject({ ok: true, truncated: true, tooComplex: true });
      if (result.ok) expect(result.events.map((event) => event.uid)).toEqual(["fine"]);
      expect(lastWorkSpent()).toBeLessThan(100);
    }
  });

  it("leaves out each costly series on its own, and reads the meetings beside it", () => {
    for (const [start, rule] of COSTLY_RULES) {
      const result = parseCalendar(
        calendar([
          ...vevent({ uid: "costly", start: `:${start}Z`, extra: [`RRULE:${rule}`] }),
          ...vevent({ uid: "fine", start: ":20260303T090000Z" }),
        ]),
        { now: NOW },
      );
      expect(result.ok, rule).toBe(true);
      if (!result.ok) continue;
      expect(
        result.events.map((event) => event.uid),
        rule,
      ).toContain("fine");
      expect(lastWorkSpent(), rule).toBeLessThanOrEqual(CALENDAR_MAX_WORK);
    }
  });

  it("finds the window's meetings of a daily series that began a thousand years ago", () => {
    const daily = (start: string) =>
      parseCalendar(calendar([...vevent({ uid: "old", start, extra: ["RRULE:FREQ=DAILY"] })]), {
        now: NOW,
      });
    const result = daily(":10000101T090000Z");
    expect(result).toMatchObject({ ok: true, truncated: false, tooComplex: false });
    if (result.ok) expect(result.events).toHaveLength(15);
    expect(lastWorkSpent()).toBeLessThan(200);
    // JavaScript reads the years 0 to 99 as 1900 to 1999, so ical.js would start such a series
    // centuries late, and walk them: it's left out instead.
    expect(daily(":00010101T090000Z")).toMatchObject({ ok: true, events: [], tooComplex: true });
  });

  it("reads the largest real calendar whole, within every budget", () => {
    const text = largeCalendar(NOW);
    const whole = parseCalendar(text, { now: NOW });
    expect(whole).toMatchObject({ ok: true, truncated: false, tooComplex: false });
    expect(lastWorkSpent()).toBeLessThanOrEqual(CALENDAR_MAX_WORK);
    const stepped = sync(text);
    expect(stepped).toMatchObject({ ok: true, truncated: false, tooComplex: false });
    expect(stepped.spent).toBeLessThanOrEqual(CALENDAR_SYNC_WORK);
    expect(prefilter(text)).toMatchObject({ truncated: false, tooComplex: false });
  });
});
