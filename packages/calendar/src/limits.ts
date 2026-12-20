// A work budget for ical.js (docs/adr/0060). ./rrule.ts and ./vtimezone.ts keep the shapes of rule
// calendars use, but a rule of those shapes can still ask ical.js for years of steps: a monthly
// rule no month meets, a long COUNT from long ago. Every loop ical.js runs while it expands a rule
// goes through one of three methods of its recurrence iterator, each pass or each 8 days, so those
// three spend units of work (about 2 µs each) from a budget, as do the copies of times and the
// zone lookups each pass makes; the parser spends one per occurrence it reads and one per 32 bytes
// of text it parses. Each charge is made before the work it pays for. Once a series has spent its
// share, the parse leaves that series out and carries on; once the parse has spent its budget, it
// stops, and what it hasn't read is left out (`tooComplex`: the feed's notice `too_complex`). And
// asked about a time far ahead, ical.js works out a zone's changes up to that year; it's never
// asked about any year more than one past the window.
//
// Patching ical.js's prototypes here, once, when this module loads, is the one way in: ical.js
// makes its iterators itself. Outside `withWorkBudget` the patched methods count nothing.
import ICAL from "ical.js";

type Iterator = InstanceType<typeof ICAL.RecurIterator>;
type Zone = InstanceType<typeof ICAL.Timezone>;
type Time = InstanceType<typeof ICAL.Time>;

/** Bytes of text one unit of work pays for parsing. */
export const WORK_TEXT_BYTES = 32;

type Scope = "parse" | "series";

/** Thrown when a budget runs out; never leaves this package. */
class BudgetSpent extends Error {
  readonly scope: Scope;
  constructor(scope: Scope) {
    super(`The calendar's ${scope} work budget is spent.`);
    this.scope = scope;
  }
}

let active = false;
let lastSpent = 0;
let parseLeft = 0;
let seriesLeft = Number.POSITIVE_INFINITY;
let spent = 0;
/** How deep in a time zone's changes ical.js is: that work is the parse's, not a series'. */
let zoneDepth = 0;
/** The last year ical.js works out a zone's changes for: the year after the window ends. */
let horizonYear = new Date().getUTCFullYear() + 1;

/** Spends `units` of work: a no-op outside `withWorkBudget`, and throws once a budget is spent. */
export function chargeWork(units: number): void {
  if (!active) return;
  spent += units;
  parseLeft -= units;
  if (parseLeft < 0) throw new BudgetSpent("parse");
  if (zoneDepth === 0) {
    seriesLeft -= units;
    if (seriesLeft < 0) throw new BudgetSpent("series");
  }
}

/** Spends the work of parsing `length` characters of text. */
export function chargeText(length: number): void {
  chargeWork(Math.ceil(length / WORK_TEXT_BYTES));
}

/** Whether an error is a spent budget, which a `catch` must let through. */
export function isBudgetSpent(error: unknown): boolean {
  return error instanceof BudgetSpent;
}

export type Budgeted<T> =
  | { readonly ok: true; readonly value: T; readonly used: number }
  | { readonly ok: false; readonly used: number };

/**
 * Runs `run` (synchronous) with `units` of work to spend, and ical.js's view of time zones ending
 * the year after `horizon`. Not reentrant.
 */
export function withWorkBudget<T>(units: number, horizon: Date, run: () => T): Budgeted<T> {
  if (active) throw new Error("withWorkBudget doesn't nest.");
  active = true;
  parseLeft = units;
  seriesLeft = Number.POSITIVE_INFINITY;
  spent = 0;
  zoneDepth = 0;
  horizonYear = horizon.getUTCFullYear() + 1;
  try {
    const value = run();
    return { ok: true, value, used: spent };
  } catch (error) {
    if (error instanceof BudgetSpent) return { ok: false, used: spent };
    throw error;
  } finally {
    active = false;
    lastSpent = spent;
    seriesLeft = Number.POSITIVE_INFINITY;
    zoneDepth = 0;
  }
}

/** The work the last `withWorkBudget` spent: for the benchmark and the tests. */
export function lastWorkSpent(): number {
  return lastSpent;
}

/** Runs one series' expansion with `units` of the parse's work; `ok: false` when they ran out. */
export function withSeriesBudget<T>(
  units: number,
  run: () => T,
): { readonly ok: true; readonly value: T } | { readonly ok: false } {
  const outer = seriesLeft;
  seriesLeft = units;
  try {
    return { ok: true, value: run() };
  } catch (error) {
    if (error instanceof BudgetSpent && error.scope === "series") return { ok: false };
    throw error;
  } finally {
    seriesLeft = outer;
  }
}

const iterator = ICAL.RecurIterator.prototype;
const checkContractingRules = iterator.check_contracting_rules;
const expandYearDays = iterator.expand_year_days;
const incrementMonthday = iterator.increment_monthday;
const ruleDayOfWeek = iterator.ruleDayOfWeek;
// Each pass of the loop that finds an occurrence checks the rule's limiting parts.
iterator.check_contracting_rules = function (this: Iterator): boolean {
  chargeWork(1);
  return checkContractingRules.call(this);
};
// A yearly rule lists a year's days, a year at a time, until a year has one.
iterator.expand_year_days = function (this: Iterator, year: number): number {
  chargeWork(2);
  const result = expandYearDays.call(this, year);
  // ...and sorts them: a year of every weekday is hundreds.
  const days = (this as unknown as { days?: unknown }).days;
  if (Array.isArray(days)) chargeWork(days.length / 8);
  return result;
};
// Stepping days walks them one at a time.
iterator.increment_monthday = function (this: Iterator, inc: number): void {
  chargeWork(Math.max(1, Math.ceil(Math.abs(inc) / 8)));
  incrementMonthday.call(this, inc);
};
// Matching days against BYDAY reads each entry again (a regular expression), for every day a month
// or year has: remembered here, as the answer depends on the entry and the week's start alone.
const weekdays = new Map<string, readonly [number, number]>();
iterator.ruleDayOfWeek = function (
  this: Iterator,
  dow: string,
  weekStart?: number,
): [number, number] {
  chargeWork(0.125);
  const key = `${dow}|${weekStart ?? ""}`;
  let found = weekdays.get(key);
  if (found === undefined) {
    const [position, day] = ruleDayOfWeek.call(this, dow, weekStart) as [number, number];
    found = [position, day];
    if (weekdays.size < 1_024) weekdays.set(key, found);
  }
  return [found[0], found[1]];
};

// Whether a day is one BYDAY names. ical.js asks nthWeekDay, which copies the time, even of a
// plain weekday that isn't the day's own, though the answer is then no (the first such weekday of
// the month has that weekday); this is ical.js's test without that question, with the same answers
// (test/limits.test.ts compares them).
const isDayInByDay = iterator.is_day_in_byday;
iterator.is_day_in_byday = function (this: Iterator, day: Time): 0 | 1 {
  const byDay = (this as unknown as { by_data?: { BYDAY?: unknown } }).by_data?.BYDAY;
  if (!Array.isArray(byDay)) return isDayInByDay.call(this, day);
  for (const entry of byDay) {
    const [position, weekday] = this.ruleDayOfWeek(entry) as [number, number];
    if (
      position === 0 ? weekday === day.dayOfWeek() : day.nthWeekDay(weekday, position) === day.day
    ) {
      return 1;
    }
  }
  return 0;
};
/** ical.js's own BYDAY test, for test/limits.test.ts to compare against. */
export const originalIsDayInByDay = isDayInByDay;

// Every comparison of a day against an ordinal weekday (nthWeekDay) copies a time; so does each
// occurrence handed out.
const time = ICAL.Time.prototype;
const cloneTime = time.clone;
time.clone = function (this: Time): Time {
  chargeWork(0.5);
  return cloneTime.call(this);
};

const zone = ICAL.Timezone.prototype;
const utcOffset = zone.utcOffset;
// Each instant read in a zone looks its changes up.
zone.utcOffset = function (this: Zone, time: Time): number {
  chargeWork(0.5);
  return utcOffset.call(this, time);
};
const ensureCoverage = zone._ensureCoverage;
zone._ensureCoverage = function (this: Zone, year: number): void {
  zoneDepth++;
  try {
    ensureCoverage.call(this, Number.isFinite(year) ? Math.min(year, horizonYear) : horizonYear);
  } finally {
    zoneDepth--;
  }
};
