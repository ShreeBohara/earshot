// Recurrence rules, checked part by part before ical.js sees them (docs/adr/0060). ical.js expands
// any rule RFC 5545 allows, and some take it minutes: one no date can meet
// (`FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30`) loops until it's stopped, and one more frequent than daily
// steps through every second since its start. Calendars repeat meetings daily, weekly, monthly or
// yearly, in the shapes Google, Outlook and iCloud write, so only those shapes are read: each part
// checked, then written back plainly. A time zone's rules change its offset once a year. The work
// budget in ./limits.ts bounds whatever gets through. Plain string scans, no regular expressions.
import { readDateTime } from "./ics";
import { upperAscii } from "./text";

export type Frequency = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";

/** A BYDAY entry: `2TU` is ordinal 2 and weekday 2; a plain `TU` has ordinal 0. */
export interface WeekdayEntry {
  readonly ordinal: number;
  /** 0 for Sunday to 6 for Saturday. */
  readonly weekday: number;
}

export interface Rule {
  readonly freq: Frequency;
  readonly interval: number;
  readonly count: number | null;
  /** The UNTIL value as written, checked to be a real date or date-time. */
  readonly until: string | null;
  readonly byDay: readonly WeekdayEntry[];
  readonly byMonthDay: readonly number[];
  readonly byMonth: readonly number[];
  readonly bySetPos: readonly number[];
  /** The week's first day, 0 for Sunday, when the rule names one. */
  readonly wkst: number | null;
}

export const WEEKDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;
const FREQUENCIES: readonly string[] = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"];
const EVENT_PARTS = new Set([
  "FREQ",
  "INTERVAL",
  "COUNT",
  "UNTIL",
  "BYDAY",
  "BYMONTHDAY",
  "BYMONTH",
  "BYSETPOS",
  "WKST",
]);
const ZONE_PARTS = new Set([
  "FREQ",
  "INTERVAL",
  "COUNT",
  "UNTIL",
  "BYDAY",
  "BYMONTHDAY",
  "BYMONTH",
  "WKST",
]);
/** Longer rule text than any calendar writes. */
const MAX_RULE_LENGTH = 512;
/** Every 1,000 days, weeks, months or years at most. */
export const MAX_INTERVAL = 1_000;
const MAX_COUNT = 1_000_000;
/** A zone part's COUNT: one change a year, for at most this many years. */
const MAX_ZONE_COUNT = 1_000;
const MAX_BYDAY = 7;
const MAX_SETPOS = 7;
/** A zone's day in a week of the month, as `BYMONTHDAY=8,9,10,11,12,13,14;BYDAY=SU`. */
const MAX_ZONE_MONTHDAYS = 7;

/** A whole number within [min, max], signed only when `signed`, or null. */
function integer(text: string, min: number, max: number, signed: boolean): number | null {
  let i = 0;
  let sign = 1;
  const first = text.charCodeAt(0);
  if (signed && (first === 43 || first === 45)) {
    if (first === 45) sign = -1;
    i = 1;
  }
  if (i >= text.length || text.length - i > 7) return null;
  let value = 0;
  for (; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 48 || code > 57) return null;
    value = value * 10 + code - 48;
  }
  value *= sign;
  return value >= min && value <= max ? value : null;
}

/** A comma-separated list of at most `max` items, each read by `read`; null if any isn't. */
function list<T>(text: string, max: number, read: (item: string) => T | null): T[] | null {
  const items = text.split(",");
  if (items.length > max) return null;
  const values: T[] = [];
  for (const item of items) {
    const value = read(item.trim());
    if (value === null) return null;
    values.push(value);
  }
  return values;
}

function weekdayIndex(code: string): number {
  return WEEKDAY_CODES.indexOf(code as (typeof WEEKDAY_CODES)[number]);
}

function weekdayEntry(text: string): WeekdayEntry | null {
  if (text.length < 2 || text.length > 5) return null;
  const weekday = weekdayIndex(text.slice(-2));
  if (weekday < 0) return null;
  const prefix = text.slice(0, -2);
  if (prefix === "") return { ordinal: 0, weekday };
  const ordinal = integer(prefix, -53, 53, true);
  return ordinal === null || ordinal === 0 ? null : { ordinal, weekday };
}

/** Whether a list has a value twice. */
function repeats(values: readonly (number | string)[]): boolean {
  return new Set(values).size !== values.length;
}

/** A rule's parts, keys and values in upper case; null if one is empty or named twice. */
function readParts(value: string, allowed: ReadonlySet<string>): Map<string, string> | null {
  const text = upperAscii(value.trim());
  if (text.length === 0 || text.length > MAX_RULE_LENGTH) return null;
  const parts = new Map<string, string>();
  for (const part of text.split(";")) {
    if (part === "") continue;
    const equals = part.indexOf("=");
    if (equals <= 0) return null;
    const key = part.slice(0, equals).trim();
    const partValue = part.slice(equals + 1).trim();
    if (!allowed.has(key) || partValue === "" || parts.has(key)) return null;
    parts.set(key, partValue);
  }
  return parts;
}

/** The parts every rule shares: FREQ, INTERVAL, COUNT, UNTIL, WKST. */
function readCommon(
  parts: ReadonlyMap<string, string>,
  maxCount: number,
): Pick<Rule, "freq" | "interval" | "count" | "until" | "wkst"> | null {
  const freq = parts.get("FREQ");
  if (freq === undefined || !FREQUENCIES.includes(freq)) return null;
  const intervalText = parts.get("INTERVAL");
  const interval = intervalText === undefined ? 1 : integer(intervalText, 1, MAX_INTERVAL, false);
  const countText = parts.get("COUNT");
  const count = countText === undefined ? null : integer(countText, 1, maxCount, false);
  const until = parts.get("UNTIL") ?? null;
  const wkstText = parts.get("WKST");
  const wkst = wkstText === undefined ? null : weekdayIndex(wkstText);
  if (interval === null || (countText !== undefined && count === null)) return null;
  // RFC 5545 §3.3.10: COUNT and UNTIL never both.
  if (count !== null && until !== null) return null;
  if (until !== null && readDateTime(until) === null) return null;
  if (wkst !== null && wkst < 0) return null;
  return { freq: freq as Frequency, interval, count, until, wkst };
}

/**
 * An event's recurrence rule, if Earshot reads its shape: daily, weekly, monthly or yearly, with
 * BYDAY (ordinals only for monthly and yearly), and for monthly and yearly rules BYMONTHDAY,
 * BYMONTH and BYSETPOS. Times of day, week numbers and days of the year aren't read, nor a part
 * named twice, nor COUNT with UNTIL.
 */
export function eventRule(value: string): Rule | null {
  const parts = readParts(value, EVENT_PARTS);
  if (parts === null) return null;
  const common = readCommon(parts, MAX_COUNT);
  if (common === null) return null;
  const calendarParts = common.freq === "MONTHLY" || common.freq === "YEARLY";

  const byDayText = parts.get("BYDAY");
  const byDay = byDayText === undefined ? [] : list(byDayText, MAX_BYDAY, weekdayEntry);
  if (byDay === null || repeats(byDay.map((day) => `${day.ordinal}${day.weekday}`))) return null;
  const byMonthText = parts.get("BYMONTH");
  const byMonth =
    byMonthText === undefined ? [] : list(byMonthText, 12, (item) => integer(item, 1, 12, false));
  const byMonthDayText = parts.get("BYMONTHDAY");
  const byMonthDay =
    byMonthDayText === undefined
      ? []
      : list(byMonthDayText, 31, (item) => {
          const day = integer(item, -31, 31, true);
          return day === 0 ? null : day;
        });
  const bySetPosText = parts.get("BYSETPOS");
  const bySetPos =
    bySetPosText === undefined
      ? []
      : list(bySetPosText, MAX_SETPOS, (item) => {
          const position = integer(item, -366, 366, true);
          return position === 0 ? null : position;
        });
  if (byMonth === null || byMonthDay === null || bySetPos === null) return null;
  if (repeats(byMonth) || repeats(byMonthDay) || repeats(bySetPos)) return null;

  // An ordinal picks a weekday within a month (at most the fifth), or within a year.
  const maxOrdinal = common.freq === "YEARLY" && byMonth.length === 0 ? 53 : 5;
  for (const day of byDay) {
    if (day.ordinal !== 0 && (!calendarParts || Math.abs(day.ordinal) > maxOrdinal)) return null;
  }
  if (!calendarParts && (byMonth.length > 0 || byMonthDay.length > 0 || bySetPos.length > 0)) {
    return null;
  }
  // BYSETPOS picks among the days the other parts give.
  if (bySetPos.length > 0 && byDay.length === 0 && byMonthDay.length === 0) return null;
  return { ...common, byDay, byMonthDay, byMonth, bySetPos };
}

/**
 * A time zone part's rule, if it changes the offset at most once a year: yearly, every year, and
 * when it names days, in one month, as the nth weekday (`BYDAY=2SU`), a day of the month, or a
 * weekday among at most seven days of it (`BYMONTHDAY=8,9,10,11,12,13,14;BYDAY=SU`).
 */
export function zoneRule(value: string): Rule | null {
  const parts = readParts(value, ZONE_PARTS);
  if (parts === null) return null;
  const common = readCommon(parts, MAX_ZONE_COUNT);
  if (common === null || common.freq !== "YEARLY" || common.interval !== 1) return null;
  const byMonthText = parts.get("BYMONTH");
  const month = byMonthText === undefined ? null : integer(byMonthText, 1, 12, false);
  const byDayText = parts.get("BYDAY");
  const day = byDayText === undefined ? null : weekdayEntry(byDayText);
  const byMonthDayText = parts.get("BYMONTHDAY");
  const byMonthDay =
    byMonthDayText === undefined
      ? []
      : list(byMonthDayText, MAX_ZONE_MONTHDAYS, (item) => {
          const monthDay = integer(item, -31, 31, true);
          return monthDay === 0 ? null : monthDay;
        });
  if ((byMonthText !== undefined && month === null) || (byDayText !== undefined && day === null)) {
    return null;
  }
  if (byMonthDay === null || repeats(byMonthDay)) return null;
  if ((day !== null || byMonthDay.length > 0) && month === null) return null;
  if (day !== null) {
    // The nth weekday, or a weekday among the listed days: not both, and not every such weekday.
    if (day.ordinal !== 0 && (Math.abs(day.ordinal) > 5 || byMonthDay.length > 0)) return null;
    if (day.ordinal === 0 && byMonthDay.length === 0) return null;
  } else if (byMonthDay.length > 1) {
    return null;
  }
  return {
    ...common,
    byDay: day === null ? [] : [day],
    byMonthDay,
    byMonth: month === null ? [] : [month],
    bySetPos: [],
  };
}

/** A rule written back as RFC 5545 text, its parts in a fixed order. */
export function ruleText(rule: Rule): string {
  const parts = [`FREQ=${rule.freq}`];
  if (rule.interval !== 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.count !== null) parts.push(`COUNT=${rule.count}`);
  if (rule.until !== null) parts.push(`UNTIL=${rule.until}`);
  if (rule.byDay.length > 0) {
    const days = rule.byDay.map(
      (day) => `${day.ordinal === 0 ? "" : day.ordinal}${WEEKDAY_CODES[day.weekday] ?? "MO"}`,
    );
    parts.push(`BYDAY=${days.join(",")}`);
  }
  if (rule.byMonthDay.length > 0) parts.push(`BYMONTHDAY=${rule.byMonthDay.join(",")}`);
  if (rule.byMonth.length > 0) parts.push(`BYMONTH=${rule.byMonth.join(",")}`);
  if (rule.bySetPos.length > 0) parts.push(`BYSETPOS=${rule.bySetPos.join(",")}`);
  if (rule.wkst !== null) parts.push(`WKST=${WEEKDAY_CODES[rule.wkst] ?? "MO"}`);
  return parts.join(";");
}
