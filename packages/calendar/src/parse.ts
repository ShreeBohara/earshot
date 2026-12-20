// Reading a calendar into the meetings of a window (Phase 7 WP5a, docs/adr/0060): from yesterday
// to 14 days ahead, by start. ./prefilter.ts first keeps what can matter to the window; ical.js
// (MPL-2.0) parses that, and expands recurring events (RRULE and RDATE, less EXDATE) with their
// changed occurrences (RECURRENCE-ID). Times convert to instants through the calendar's own time
// zone definitions (VTIMEZONE), or, for a TZID it names without defining, the runtime's time zone
// data, so a series keeps its wall-clock time across a daylight-saving change.
//
// Kept: timed meetings with someone besides the organizer, at most 500 per window. Skipped:
// all-day events, events with no attendees, and cancelled ones, which never count toward the cap.
// A cancelled occurrence comes back marked `cancelled` (at most 100), so a meeting page opened from
// an older link can say it was cancelled rather than not found; lists never show one.
//
// Every parse runs on a work budget (./limits.ts): a series that spends its share, and whatever a
// parse hasn't read when it spends the whole, is left out, and the result says so (`tooComplex`,
// recorded as the fixed code `too_complex`). The budgets bound the CPU a calendar can cost, however
// it's written (docs/adr/0060).
import ICAL from "ical.js";
import { calendarAddress } from "./email";
import { daysInMonth, weekday } from "./ics";
import { chargeText, chargeWork, isBudgetSpent, withSeriesBudget, withWorkBudget } from "./limits";
import {
  MAX_ZONES,
  PREFILTER_MAX_BYTES,
  PREFILTER_MAX_EVENTS,
  prefilterCalendar,
  type WindowUnit,
  windowCalendarText,
} from "./prefilter";
import { lowerAscii, plainText, upperAscii } from "./text";
import type { Zone } from "./vtimezone";
import { wallTimeToUtc } from "./zones";

type Component = InstanceType<typeof ICAL.Component>;
type Property = InstanceType<typeof ICAL.Property>;
type Time = InstanceType<typeof ICAL.Time>;
type Recur = InstanceType<typeof ICAL.Recur>;

const DAY_MS = 86_400_000;
/** The window: from a day before now to 14 days after it. */
export const CALENDAR_PAST_MS = DAY_MS;
export const CALENDAR_AHEAD_MS = 14 * DAY_MS;
/** The most meetings kept per feed and window. */
export const CALENDAR_MAX_EVENTS = 500;
/** The most cancelled occurrences kept besides. */
export const CALENDAR_MAX_CANCELLED = 100;
/**
 * How much of a window's events (bytes of their text) one step of a sync parses: at most about
 * 4 ms of CPU once the parser is warm, measured on the largest calendar (docs/adr/0060).
 */
export const CALENDAR_STEP_BYTES = 16 * 1024;
/**
 * Units of work (./limits.ts, about 2 µs each) a parse in one go may spend, one step of a sync,
 * a sync's steps together, and one series within any of them. Measured on the largest calendar
 * (test/large.ts) over a year of dates: in one go it takes 7,982 to 9,115; in steps, at most
 * 10,173 together (each step reads its time zones again, and a step that runs out reads the unit
 * it was on again), and it never loses a meeting to a budget. docs/adr/0060 has the measurements.
 */
export const CALENDAR_MAX_WORK = 9_728;
export const CALENDAR_STEP_WORK = 2_304;
export const CALENDAR_SYNC_WORK = 10_752;
export const CALENDAR_SERIES_WORK = 1_024;
/** The longest a meeting is read to last. */
const MAX_DURATION_MS = 31 * DAY_MS;
/** The furthest an instant can be from 1970 and still be a `Date`. */
const MAX_INSTANT_MS = 8.64e15;
const MAX_ATTENDEES = 100;
const MAX_TITLE = 200;
const MAX_LOCATION = 200;
const MAX_NAME = 100;
const MAX_ZONE = 64;
/** The longest TZID ./vtimezone.ts keeps, and the longest zone it writes, with room to spare. */
const MAX_ZONE_ID = 128;
const MAX_ZONE_TEXT = 4_096;
const MAX_UID = 255;

export interface CalendarPerson {
  /** Lower case. */
  readonly email: string;
  /** The calendar's display name for them (CN), when it gives one besides the address. */
  readonly name: string | null;
}

export interface CalendarEvent {
  /** The event's UID: one per series. */
  readonly uid: string;
  /** "" for a one-off meeting; an occurrence of a series: its original start, in UTC ISO form. */
  readonly recurrenceId: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
  /** The time zone the calendar gave the start in (a TZID, "UTC"), or null for a floating time. */
  readonly timeZone: string | null;
  /** "" when the calendar gives none. */
  readonly title: string;
  readonly location: string | null;
  readonly organizer: CalendarPerson | null;
  /** Everyone invited but the organizer (rooms and equipment aside): at least one. */
  readonly attendees: readonly CalendarPerson[];
  readonly cancelled: boolean;
}

/** Why a calendar couldn't be read: not a calendar, or one ical.js can't parse. */
export type CalendarParseError = "not_calendar" | "parse_failed";

export type CalendarParseResult =
  | {
      readonly ok: true;
      /** By start, then UID. */
      readonly events: readonly CalendarEvent[];
      /** True when the window held more than the caps let through. */
      readonly truncated: boolean;
      /**
       * True when events were left out for the work they'd take to read (`too_complex`, the
       * calendar's notice): a series past its share, or what was left when the budget ran out.
       * `truncated` is then true too.
       */
      readonly tooComplex: boolean;
    }
  | { readonly ok: false; readonly code: CalendarParseError };

export interface CalendarWindow {
  readonly from: Date;
  readonly to: Date;
}

/**
 * A calendar cut down to a window by ./prefilter.ts: what a sync keeps between its steps, as JSON
 * (`readCalendarCut` reads it back). Compact: no descriptions or alarms.
 */
export interface CalendarCut {
  /** The calendar's default time zone (`X-WR-TIMEZONE`), for times that name none. */
  readonly calendarZone: string | null;
  /** Its time zone definitions, rebuilt. */
  readonly zones: readonly Zone[];
  /** Its events near the window: a series with its changed occurrences, or a one-off event. */
  readonly units: readonly WindowUnit[];
  /** True when the calendar held more events near the window than Earshot reads. */
  readonly truncated: boolean;
  /** True when a series near the window was left out for a rule Earshot doesn't read. */
  readonly tooComplex: boolean;
}

export type CalendarStepResult =
  | {
      readonly ok: true;
      /** The step's meetings, before the caps: `capCalendarEvents` takes them all at the end. */
      readonly events: readonly CalendarEvent[];
      readonly truncated: boolean;
      /**
       * As `CalendarParseResult`'s: a unit too much for a step on its own is left out too, and
       * when the sync has spent `CALENDAR_SYNC_WORK`, the units after (and `next` is null).
       */
      readonly tooComplex: boolean;
      /** The unit the next step starts at, or null when this was the last. */
      readonly next: number | null;
      /** The work the sync has done with this step: the next step's `spent`. */
      readonly spent: number;
    }
  | { readonly ok: false; readonly code: CalendarParseError };

/** The window of meetings Earshot keeps, as of `now`: starts from a day ago to 14 days ahead. */
export function calendarWindow(now: Date): CalendarWindow {
  return {
    from: new Date(now.getTime() - CALENDAR_PAST_MS),
    to: new Date(now.getTime() + CALENDAR_AHEAD_MS),
  };
}

/** A parameter's value as a string, or null. */
function param(prop: Property | null, name: string): string | null {
  if (prop === null) return null;
  const value = prop.getParameter(name);
  if (typeof value === "string") return value;
  return Array.isArray(value) && typeof value[0] === "string" ? value[0] : null;
}

/** A property's first value when it is text. */
function textValue(component: Component, name: string): string | null {
  const value = component.getFirstPropertyValue(name);
  return typeof value === "string" ? value : null;
}

function timeOf(prop: Property | null): Time | null {
  if (prop === null) return null;
  const value = prop.getFirstValue();
  return value instanceof ICAL.Time ? value : null;
}

/** The IANA names a TZID may hold after a vendor's prefix ("/mozilla.org/…/America/New_York"). */
function zoneNames(tzid: string): string[] {
  const names = [tzid];
  const parts = tzid.split("/").filter((part) => part !== "");
  for (const take of [3, 2]) {
    if (parts.length > take) names.push(parts.slice(-take).join("/"));
  }
  return names;
}

/**
 * The instant a time names. ical.js has resolved UTC times and the calendar's own time zones; a
 * floating time, or one in a zone the calendar names without defining, reads as a wall-clock time
 * in that zone if the runtime knows it, else in the calendar's default zone, else as UTC.
 */
function instantOf(time: Time, tzid: string | null, calendarZone: string | null): number {
  if (time.zone && time.zone.tzid !== "floating") return time.toUnixTime() * 1000;
  const wall = {
    year: time.year,
    month: time.month,
    day: time.day,
    hour: time.hour,
    minute: time.minute,
    second: time.second,
  };
  const candidates = [...(tzid === null ? [] : zoneNames(tzid)), calendarZone];
  for (const zone of candidates) {
    if (zone === null) continue;
    const ms = wallTimeToUtc(wall, zone);
    if (ms !== null) return ms;
  }
  return Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute, time.second);
}

/** FNV-1a, for ids made from text: short and stable, not secret. */
function fnv(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** A UID as stored: no control characters, and at most 255 characters. */
function storedUid(uid: string): string {
  let clean = "";
  for (let i = 0; i < uid.length; i++) {
    const code = uid.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) clean += uid[i];
  }
  clean = clean.trim();
  return clean.length <= MAX_UID ? clean : `${clean.slice(0, MAX_UID - 9)}#${fnv(clean)}`;
}

function person(prop: Property): CalendarPerson | null {
  const email = calendarAddress(prop.getFirstValue());
  if (email === null) return null;
  const cn = plainText(param(prop, "cn"), MAX_NAME);
  return { email, name: cn === "" || lowerAscii(cn) === email ? null : cn };
}

/** What one VEVENT says about its meeting, read once however many occurrences it has. */
interface Item {
  readonly component: Component;
  readonly uid: string;
  readonly start: Time;
  readonly startMs: number;
  /** The TZID its start names, if any. */
  readonly tzid: string | null;
  readonly durationMs: number;
  readonly allDay: boolean;
  readonly cancelled: boolean;
  readonly timeZone: string | null;
  readonly title: string;
  readonly location: string | null;
  readonly organizer: CalendarPerson | null;
  readonly attendees: readonly CalendarPerson[];
}

function readItem(component: Component, calendarZone: string | null): Item | null {
  const dtstartProp = component.getFirstProperty("dtstart");
  const start = timeOf(dtstartProp);
  if (start === null) return null;
  const tzid = param(dtstartProp, "tzid");
  const startMs = instantOf(start, tzid, calendarZone);
  if (!Number.isFinite(startMs)) return null;
  let endMs = startMs;
  const dtendProp = component.getFirstProperty("dtend");
  const end = timeOf(dtendProp);
  if (end !== null) {
    endMs = instantOf(end, param(dtendProp, "tzid") ?? tzid, calendarZone);
  } else {
    const duration = component.getFirstPropertyValue("duration");
    if (duration instanceof ICAL.Duration) endMs = startMs + duration.toSeconds() * 1000;
  }
  const durationMs =
    Number.isFinite(endMs) && endMs > startMs ? Math.min(endMs - startMs, MAX_DURATION_MS) : 0;

  const organizerProp = component.getFirstProperty("organizer");
  const organizer = organizerProp === null ? null : person(organizerProp);
  const attendees: CalendarPerson[] = [];
  const seen = new Set<string>(organizer === null ? [] : [organizer.email]);
  for (const prop of component.getAllProperties("attendee")) {
    const kind = param(prop, "cutype");
    // Rooms and equipment are booked as attendees; they aren't people.
    if (kind !== null && ["ROOM", "RESOURCE"].includes(upperAscii(kind))) continue;
    const found = person(prop);
    if (found === null || seen.has(found.email)) continue;
    seen.add(found.email);
    attendees.push(found);
    if (attendees.length >= MAX_ATTENDEES) break;
  }

  const status = textValue(component, "status");
  const location = plainText(textValue(component, "location"), MAX_LOCATION);
  const zoneName = tzid === null ? null : plainText(tzid, MAX_ZONE);
  return {
    component,
    uid: storedUid(textValue(component, "uid") ?? ""),
    start,
    startMs,
    tzid,
    durationMs,
    allDay: start.isDate,
    cancelled: status !== null && upperAscii(status.trim()) === "CANCELLED",
    timeZone: zoneName || (start.zone?.tzid === "UTC" ? "UTC" : calendarZone),
    title: plainText(textValue(component, "summary"), MAX_TITLE),
    location: location === "" ? null : location,
    organizer,
    attendees,
  };
}

const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** Where a series' expansion starts, and the occurrences its COUNT leaves from there. */
interface Start {
  readonly time: Time;
  readonly count: number | null;
}

/** A time moved by whole days of its own calendar, at the same wall-clock time. */
function shiftDays(time: Time, days: number): Time {
  const date = new Date(0);
  date.setUTCFullYear(time.year, time.month - 1, time.day + days);
  const shifted = time.clone();
  shifted.year = date.getUTCFullYear();
  shifted.month = date.getUTCMonth() + 1;
  shifted.day = date.getUTCDate();
  return shifted;
}

/** A time moved by whole months, its day of the month kept (the caller makes sure it exists). */
function shiftMonths(time: Time, months: number): Time {
  const index = time.year * 12 + time.month - 1 + months;
  const shifted = time.clone();
  shifted.year = Math.floor(index / 12);
  shifted.month = (index % 12) + 1;
  return shifted;
}

/** A rule part's values as numbers (ical.js keeps some as text); null if one isn't a whole number. */
function numbers(values: unknown): number[] | null {
  if (values === undefined) return [];
  if (!Array.isArray(values)) return null;
  const out: number[] = [];
  for (const value of values) {
    const number = Number(value);
    if (!Number.isInteger(number)) return null;
    out.push(number);
  }
  return out;
}

/** The days of a month a monthly rule picks: what `monthlyDays` reads of the rule. */
interface MonthlyParts {
  /** [ordinal, weekday]: 0 for every one of that weekday in the month. */
  readonly byDay: readonly (readonly [number, number])[];
  readonly byMonthDay: readonly number[];
  readonly byMonth: readonly number[];
  readonly bySetPos: readonly number[];
  /** The start's day of the month, for a rule that picks no days. */
  readonly day: number;
}

/** A monthly rule's parts, when they're ones `monthlyDays` reads: not BYDAY with BYMONTHDAY. */
function monthlyParts(rule: Recur, day: number): MonthlyParts | null {
  const names = Object.entries(rule.parts)
    .filter(([, values]) => Array.isArray(values) && values.length > 0)
    .map(([name]) => name);
  if (names.some((name) => !["BYDAY", "BYMONTHDAY", "BYMONTH", "BYSETPOS"].includes(name))) {
    return null;
  }
  const byMonthDay = numbers(rule.parts.BYMONTHDAY);
  const byMonth = numbers(rule.parts.BYMONTH);
  const bySetPos = numbers(rule.parts.BYSETPOS);
  if (byMonthDay === null || byMonth === null || bySetPos === null) return null;
  const byDay: [number, number][] = [];
  for (const code of rule.parts.BYDAY ?? []) {
    const text = upperAscii(String(code));
    const weekdayIndex = WEEKDAYS.indexOf(text.slice(-2));
    const ordinal = text.length > 2 ? Number(text.slice(0, -2)) : 0;
    if (weekdayIndex < 0 || !Number.isInteger(ordinal) || Math.abs(ordinal) > 5) return null;
    byDay.push([ordinal, weekdayIndex]);
  }
  if (byDay.length > 0 && byMonthDay.length > 0) return null;
  return { byDay, byMonthDay, byMonth, bySetPos, day };
}

/** The days, in order, a monthly rule picks in a month (RFC 5545 §3.3.10's table). */
function monthlyDays(year: number, month: number, parts: MonthlyParts): number[] {
  if (parts.byMonth.length > 0 && !parts.byMonth.includes(month)) return [];
  const length = daysInMonth(year, month);
  const picked = new Set<number>();
  if (parts.byDay.length > 0) {
    const first = weekday(year, month, 1);
    for (const [ordinal, day] of parts.byDay) {
      const firstOfThem = 1 + ((day - first + 7) % 7);
      const all: number[] = [];
      for (let date = firstOfThem; date <= length; date += 7) all.push(date);
      const one = ordinal === 0 ? null : ordinal > 0 ? all[ordinal - 1] : all[all.length + ordinal];
      if (ordinal === 0) for (const date of all) picked.add(date);
      else if (one !== undefined && one !== null) picked.add(one);
    }
  } else if (parts.byMonthDay.length > 0) {
    for (const value of parts.byMonthDay) {
      const date = value > 0 ? value : length + value + 1;
      if (date >= 1 && date <= length) picked.add(date);
    }
  } else if (parts.day <= length) {
    picked.add(parts.day);
  }
  const days = [...picked].sort((a, b) => a - b);
  if (parts.bySetPos.length === 0) return days;
  const set = new Set<number>();
  for (const position of parts.bySetPos) {
    const date = position > 0 ? days[position - 1] : days[days.length + position];
    if (date !== undefined) set.add(date);
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * A monthly series moved to one of its own occurrences: the first of the last month on the rule's
 * grid with one two days or more before `from`, so the moved start is never in the window. With a
 * COUNT, the occurrences before it come off the count, counted a month at a time on the grid (a
 * unit of work a month), and "ended" when the count runs out first. Only when the start is itself
 * an occurrence, so the count starts where ical.js starts it; otherwise null, as for parts
 * `monthlyDays` doesn't read, and the caller moves it as any rule.
 */
function monthlyMove(
  rule: Recur,
  start: Time,
  count: number | null,
  from: number,
): Start | "ended" | null {
  const parts = monthlyParts(rule, start.day);
  if (parts === null) return null;
  const interval = rule.interval > 0 ? rule.interval : 1;
  const startDays = monthlyDays(start.year, start.month, parts);
  if (!startDays.includes(start.day)) return null;
  const target = new Date(from - 2 * DAY_MS);
  const targetIndex = target.getUTCFullYear() * 12 + target.getUTCMonth();
  const targetDay = target.getUTCDate();
  const startIndex = start.year * 12 + start.month - 1;
  if (startIndex + interval > targetIndex) return null;
  const days = (index: number) => monthlyDays(Math.floor(index / 12), (index % 12) + 1, parts);
  /** The month's first occurrence when it's before the target. */
  const firstBefore = (index: number, list: readonly number[]) => {
    const first = list[0];
    return first !== undefined && (index < targetIndex || first < targetDay) ? first : null;
  };
  const moved = (index: number, day: number): Time => {
    const time = start.clone();
    time.year = Math.floor(index / 12);
    time.month = (index % 12) + 1;
    time.day = day;
    return time;
  };
  const last = startIndex + Math.floor((targetIndex - startIndex) / interval) * interval;
  if (count === null) {
    // Nothing to count: back from the grid's last month by the target's, to one with an occurrence
    // before it (BYMONTH can leave most months without one).
    for (
      let index = last, tries = 0;
      index > startIndex && tries < 48;
      index -= interval, tries++
    ) {
      chargeWork(1);
      const day = firstBefore(index, days(index));
      if (day !== null) return { time: moved(index, day), count: null };
    }
    return null;
  }
  // Occurrences from the start to the month being looked at.
  let before = startDays.filter((day) => day >= start.day).length;
  let found: { readonly index: number; readonly day: number; readonly before: number } | null =
    null;
  for (let index = startIndex + interval; index <= last; index += interval) {
    if (before >= count) return "ended";
    chargeWork(1);
    const list = days(index);
    const day = firstBefore(index, list);
    if (day !== null) found = { index, day, before };
    before += list.length;
  }
  if (found === null) return null;
  const left = count - found.before;
  return left > 0 ? { time: moved(found.index, found.day), count: left } : "ended";
}

/**
 * A later start for a series that began long before the window, so expanding it doesn't step
 * through years of occurrences. A rule's pattern repeats every period: a daily rule's interval in
 * days (a week's worth when it picks weekdays), a weekly rule's interval in weeks, a monthly
 * rule's interval in months (or whole years of it, when it picks months), and a yearly rule's in
 * years. Moved by whole periods, at the same wall-clock time, the start yields the series' own
 * occurrences from there on, so its EXDATEs and changed occurrences still line up; the moved start
 * itself, which an expansion always yields first, lands at least two days before the window and
 * is never kept. A COUNT counts from the real start: where every period holds the same number of
 * occurrences, the periods skipped come off it ("ended" when nothing is left), and otherwise the
 * series starts where it starts, within its work budget.
 */
function fastForward(rule: Recur, item: Item, from: number): Start | "ended" {
  const start = item.start;
  const count = typeof rule.count === "number" && rule.count > 0 ? rule.count : null;
  const stay: Start = { time: start, count };
  const interval = rule.interval > 0 ? rule.interval : 1;
  const parts = Object.entries(rule.parts)
    .filter(([, values]) => Array.isArray(values) && values.length > 0)
    .map(([name]) => name);
  // Whole days the start can move and still be two days before the window.
  const days = Math.floor((from - item.startMs) / DAY_MS) - 2;
  if (days <= 0) return stay;

  if (rule.freq === "DAILY" || rule.freq === "WEEKLY") {
    if (parts.some((name) => name !== "BYDAY")) return stay;
    const byday = (rule.parts.BYDAY ?? []).map((code) => WEEKDAYS.indexOf(upperAscii(code)));
    if (byday.some((day) => day < 0)) return stay;
    const period = rule.freq === "WEEKLY" || byday.length > 0 ? interval * 7 : interval;
    const periods = Math.floor(days / period);
    if (periods < 1) return stay;
    if (count === null) return { time: shiftDays(start, periods * period), count: null };
    // Each period holds the same occurrences when the start is one of them.
    const first = weekday(start.year, start.month, start.day);
    if (byday.length > 0 && !byday.includes(first)) return stay;
    let each = 1;
    if (rule.freq === "WEEKLY" && byday.length > 0) {
      each = new Set(byday).size;
    } else if (rule.freq === "DAILY" && byday.length > 0) {
      each = 0;
      for (let step = 0; step < 7; step++) {
        if (byday.includes((first + step * interval) % 7)) each++;
      }
    }
    const left = count - periods * each;
    return left > 0 ? { time: shiftDays(start, periods * period), count: left } : "ended";
  }
  if (rule.freq === "MONTHLY") {
    const moved = monthlyMove(rule, start, count, from);
    if (moved !== null) return moved;
    if (count !== null) return stay;
  }
  if (rule.freq === "MONTHLY" && start.day <= 28) {
    // Whole months, when the start's day is in every month: the rule's interval, or whole years
    // of it when it picks months.
    const period = parts.includes("BYMONTH") ? interval * 12 : interval;
    const target = new Date(from - 3 * DAY_MS);
    let months =
      (target.getUTCFullYear() - start.year) * 12 + target.getUTCMonth() + 1 - start.month;
    if (target.getUTCDate() < start.day) months -= 1;
    const periods = Math.floor(months / period);
    if (periods < 1) return stay;
    return { time: shiftMonths(start, periods * period), count: null };
  }
  if (rule.freq === "MONTHLY" || rule.freq === "YEARLY") {
    // Whole years of the rule's interval; 29 February has no date to move to in most years.
    if (start.month === 2 && start.day === 29) return stay;
    const years = Math.floor(days / 366);
    const shift = years - (years % interval);
    if (shift <= 0) return stay;
    if (count === null) return { time: shiftMonths(start, shift * 12), count: null };
    if (parts.length > 0) return stay;
    const left = count - shift / interval;
    return left > 0 ? { time: shiftMonths(start, shift * 12), count: left } : "ended";
  }
  return stay;
}

/**
 * The meetings in the window `calendarWindow(now)` from a calendar's text, in one go: for a save,
 * an upload, and tests. A sync takes the same steps a few at a time (`cutCalendar`,
 * `parseCalendarStep`, `capCalendarEvents`). Never throws: text that isn't a calendar, or that
 * ical.js can't parse, is a result; so is one that takes more than `CALENDAR_MAX_WORK` to read,
 * with the events it read before then.
 */
export function parseCalendar(text: string, options: { readonly now: Date }): CalendarParseResult {
  const { from, to } = windowMs(options.now);
  const filtered = prefilterCalendar(text, { from, to });
  if (filtered === null) return { ok: false, code: "not_calendar" };
  const parsed = parseWindow(filtered.text, filtered.calendarZone, from, to, CALENDAR_MAX_WORK);
  if (!parsed.ok) return parsed;
  // Out of work, the units it hadn't read are left out.
  return capCalendarEvents(
    parsed.events,
    parsed.truncated || parsed.ranOut || filtered.truncated,
    parsed.tooComplex || parsed.ranOut || filtered.tooComplex,
  );
}

/** A calendar cut down to the window as of `now`, for a sync to parse in steps; null if it isn't one. */
export function cutCalendar(text: string, options: { readonly now: Date }): CalendarCut | null {
  const filtered = prefilterCalendar(text, windowMs(options.now));
  if (filtered === null) return null;
  return {
    calendarZone: filtered.calendarZone,
    zones: filtered.zones,
    units: filtered.units,
    truncated: filtered.truncated,
    tooComplex: filtered.tooComplex,
  };
}

const isText = (value: unknown, most: number): value is string =>
  typeof value === "string" && value.length <= most;

/**
 * A cut as `cutCalendar` gave it, read back from storage (`JSON.parse` of its JSON); null for
 * anything else, so a sync starts over rather than parse what it didn't write.
 */
export function readCalendarCut(value: unknown): CalendarCut | null {
  if (typeof value !== "object" || value === null) return null;
  const { calendarZone, zones, units, truncated, tooComplex } = value as Record<string, unknown>;
  if (calendarZone !== null && !isText(calendarZone, MAX_ZONE)) return null;
  if (typeof truncated !== "boolean" || typeof tooComplex !== "boolean") return null;
  if (!Array.isArray(zones) || zones.length > MAX_ZONES) return null;
  if (!Array.isArray(units) || units.length > PREFILTER_MAX_EVENTS) return null;
  const readZones: Zone[] = [];
  for (const zone of zones as unknown[]) {
    if (typeof zone !== "object" || zone === null) return null;
    const { tzid, text } = zone as Record<string, unknown>;
    if (!isText(tzid, MAX_ZONE_ID) || !isText(text, MAX_ZONE_TEXT)) return null;
    readZones.push({ tzid, text });
  }
  const readUnits: WindowUnit[] = [];
  let bytes = 0;
  for (const unit of units as unknown[]) {
    if (typeof unit !== "object" || unit === null) return null;
    const { text, tzids } = unit as Record<string, unknown>;
    if (!isText(text, PREFILTER_MAX_BYTES) || !Array.isArray(tzids)) return null;
    if (tzids.length > 1_024 || !tzids.every((tzid) => isText(tzid, MAX_ZONE_ID))) {
      return null;
    }
    bytes += text.length;
    if (bytes > PREFILTER_MAX_BYTES) return null;
    readUnits.push({ text, tzids: tzids as string[] });
  }
  return {
    calendarZone: calendarZone as string | null,
    zones: readZones,
    units: readUnits,
    truncated,
    tooComplex,
  };
}

/**
 * One step of a sync: the meetings of a cut's units from `from`, as many as fit in `maxBytes` of
 * their text (at least one), with the time zones they name, within `CALENDAR_STEP_WORK`: a step
 * that spends it ends after the last unit it finished, and the next starts at the one it didn't (a
 * unit that spends it on its own is left out, `tooComplex`). `spent` is the work the sync's steps
 * have done before this one: once they've spent `CALENDAR_SYNC_WORK` in all, the sync ends, and
 * the units it didn't read are left out. `cut` is `cutCalendar(…)`'s, and `now` the same instant
 * it was cut for, so every step reads the same window.
 */
export function parseCalendarStep(
  cut: CalendarCut,
  options: {
    readonly now: Date;
    readonly from: number;
    readonly spent?: number;
    readonly maxBytes?: number;
  },
): CalendarStepResult {
  const { from, to } = windowMs(options.now);
  const first = Math.max(0, Math.floor(options.from));
  const spent = Math.max(0, options.spent ?? 0);
  const left = CALENDAR_SYNC_WORK - spent;
  const budget = options.maxBytes ?? CALENDAR_STEP_BYTES;
  const units: WindowUnit[] = [];
  let bytes = 0;
  let index = first;
  for (; index < cut.units.length; index++) {
    const unit = cut.units[index];
    if (unit === undefined || (units.length > 0 && bytes + unit.text.length > budget)) break;
    units.push(unit);
    bytes += unit.text.length;
  }
  if (units.length === 0) {
    return { ok: true, events: [], truncated: false, tooComplex: false, next: null, spent };
  }
  if (left <= 0) {
    return { ok: true, events: [], truncated: true, tooComplex: true, next: null, spent };
  }
  const text = windowCalendarText(cut.calendarZone, cut.zones, units);
  // The step's share, or what the sync has left: spending that ends the sync.
  const last = left <= CALENDAR_STEP_WORK;
  const parsed = parseWindow(text, cut.calendarZone, from, to, Math.min(CALENDAR_STEP_WORK, left));
  if (!parsed.ok) return parsed;
  const ended = last && parsed.ranOut;
  // A step that ran out goes on from the unit it was reading (or, when that was its first, the
  // one after: that unit is too much for a step, and left out).
  const after = first + Math.max(parsed.done, 1);
  return {
    ok: true,
    events: parsed.events,
    truncated: parsed.truncated || ended,
    tooComplex: parsed.tooComplex || ended,
    next: !ended && after < cut.units.length ? after : null,
    spent: spent + parsed.used,
  };
}

/**
 * A window's meetings as kept: by start, then UID, each occurrence once, at most 500 meetings and
 * 100 cancelled occurrences.
 */
export function capCalendarEvents(
  found: readonly CalendarEvent[],
  truncatedBefore = false,
  tooComplex = false,
): {
  readonly ok: true;
  readonly events: readonly CalendarEvent[];
  readonly truncated: boolean;
  readonly tooComplex: boolean;
} {
  let truncated = truncatedBefore || tooComplex;
  const sorted = [...found].sort(
    (a, b) =>
      a.startsAt.getTime() - b.startsAt.getTime() ||
      (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0) ||
      (a.recurrenceId < b.recurrenceId ? -1 : a.recurrenceId > b.recurrenceId ? 1 : 0),
  );
  const events: CalendarEvent[] = [];
  const keys = new Set<string>();
  let meetings = 0;
  let cancelled = 0;
  for (const event of sorted) {
    const key = `${event.uid}\u0000${event.recurrenceId}`;
    if (keys.has(key)) continue;
    keys.add(key);
    if (event.cancelled ? cancelled >= CALENDAR_MAX_CANCELLED : meetings >= CALENDAR_MAX_EVENTS) {
      truncated = truncated || !event.cancelled;
      continue;
    }
    if (event.cancelled) cancelled++;
    else meetings++;
    events.push(event);
  }
  return { ok: true, events, truncated, tooComplex };
}

function windowMs(now: Date): { readonly from: number; readonly to: number } {
  const window = calendarWindow(now);
  return { from: window.from.getTime(), to: window.to.getTime() };
}

type WindowParse =
  | {
      readonly ok: true;
      readonly events: CalendarEvent[];
      readonly truncated: boolean;
      readonly tooComplex: boolean;
      /** How many of the text's units (by UID, in order) were read, in full or left out. */
      readonly done: number;
      /** The work it did. */
      readonly used: number;
      /**
       * True when it spent its budget before reading every unit: the unit it was reading isn't
       * among the `done`, unless it was the first, which is then left out (`tooComplex`).
       */
      readonly ranOut: boolean;
    }
  | { readonly ok: false; readonly code: CalendarParseError };

/** What `expand` has read so far: kept when the work budget runs out part way. */
interface Progress {
  readonly events: CalendarEvent[];
  done: number;
  truncated: boolean;
  tooComplex: boolean;
}

/**
 * Parses a window's calendar text and expands its meetings within `work`; never throws. When it
 * spends that, the units read before then are the result (`ranOut`); when it was reading the first,
 * that one is left out, and counted as done.
 */
function parseWindow(
  text: string,
  calendarZone: string | null,
  from: number,
  to: number,
  work: number,
): WindowParse {
  const progress: Progress = { events: [], done: 0, truncated: false, tooComplex: false };
  const budgeted = withWorkBudget(work, new Date(to), (): WindowParse | null => {
    chargeText(text.length);
    let root: Component;
    try {
      const jcal: unknown = ICAL.parse(text);
      if (!Array.isArray(jcal) || jcal[0] !== "vcalendar")
        return { ok: false, code: "parse_failed" };
      root = new ICAL.Component(jcal);
    } catch (error) {
      if (isBudgetSpent(error)) throw error;
      return { ok: false, code: "parse_failed" };
    }
    try {
      expand(root, calendarZone, from, to, progress);
      return null;
    } catch (error) {
      if (isBudgetSpent(error)) throw error;
      return { ok: false, code: "parse_failed" };
    }
  });
  const used = budgeted.used;
  if (budgeted.ok) return budgeted.value ?? { ok: true, ...progress, used, ranOut: false };
  const dropped = progress.done === 0;
  return {
    ok: true,
    events: progress.events,
    done: dropped ? 1 : progress.done,
    truncated: progress.truncated || dropped,
    tooComplex: progress.tooComplex || dropped,
    used,
    ranOut: true,
  };
}

/** An instant as an ISO string, when it is one a `Date` can hold. */
function isoInstant(ms: number): string | null {
  return Number.isFinite(ms) && Math.abs(ms) <= MAX_INSTANT_MS ? new Date(ms).toISOString() : null;
}

/**
 * The meeting an item makes at `startMs`, or null when it isn't one: all day, outside the window,
 * or with no one invited. `recurrence` is the instant of the occurrence it is, for a series.
 */
function meeting(
  window: { readonly from: number; readonly to: number },
  item: Item,
  startMs: number,
  endMs: number,
  recurrence: number | null,
  base?: Item,
): CalendarEvent | null {
  if (item.allDay || startMs < window.from || startMs >= window.to) return null;
  // A changed occurrence that leaves out who's invited, or its title, keeps its series'.
  const people = item.attendees.length > 0 || item.organizer !== null || !base ? item : base;
  if (people.attendees.length === 0) return null;
  const recurrenceId = recurrence === null ? "" : isoInstant(recurrence);
  if (recurrenceId === null) return null;
  return {
    uid: item.uid || base?.uid || `nouid-${fnv(`${startMs}|${item.title}`)}`,
    recurrenceId,
    startsAt: new Date(startMs),
    endsAt: new Date(Math.max(endMs, startMs)),
    timeZone: item.timeZone,
    title: item.title || base?.title || "",
    location: item.location ?? base?.location ?? null,
    organizer: people.organizer,
    attendees: people.attendees,
    cancelled: item.cancelled || (base?.cancelled ?? false),
  };
}

/** One series' meetings in the window, with its changed occurrences (`changed`). */
function expandSeries(
  master: Component,
  changed: readonly Component[],
  calendarZone: string | null,
  window: { readonly from: number; readonly to: number },
): CalendarEvent[] {
  const events: CalendarEvent[] = [];
  const add = (event: CalendarEvent | null): void => {
    if (event !== null) events.push(event);
  };
  const item = readItem(master, calendarZone);
  if (item === null || item.allDay) return events;
  // Its changed occurrences, by the instant each replaces.
  const overrides = new Map<number, Component>();
  for (const component of changed) {
    const prop = component.getFirstProperty("recurrence-id");
    const time = timeOf(prop);
    if (time === null || time.isDate) continue;
    overrides.set(instantOf(time, param(prop, "tzid") ?? item.tzid, calendarZone), component);
  }
  const excluded = new Set<number>();
  for (const prop of master.getAllProperties("exdate")) {
    for (const value of prop.getValues()) {
      chargeWork(1);
      if (value instanceof ICAL.Time && !value.isDate) {
        excluded.add(instantOf(value, param(prop, "tzid") ?? item.tzid, calendarZone));
      }
    }
  }
  // ical.js reads each RDATE into a time of its own, and keeps them in order.
  for (const prop of master.getAllProperties("rdate")) chargeWork(2 * prop.getValues().length);
  const replace = (originalMs: number, override: Component): void => {
    const moved = readItem(override, calendarZone);
    if (moved === null) return;
    add(meeting(window, moved, moved.startMs, moved.startMs + moved.durationMs, originalMs, item));
  };

  const rule = master.getFirstProperty("rrule")?.getFirstValue();
  const start =
    rule instanceof ICAL.Recur
      ? fastForward(rule, item, window.from)
      : { time: item.start, count: null };
  if (start !== "ended") {
    if (rule instanceof ICAL.Recur && start.count !== null) rule.count = start.count;
    let expansion: InstanceType<typeof ICAL.RecurExpansion> | null = null;
    try {
      expansion = new ICAL.RecurExpansion({ component: master, dtstart: start.time });
    } catch (error) {
      // ical.js refuses a rule it finds malformed: the series has no occurrences to read.
      if (isBudgetSpent(error)) throw error;
    }
    while (expansion !== null) {
      let occurrence: Time | null;
      try {
        occurrence = expansion.next() ?? null;
      } catch (error) {
        // ical.js gives up on a rule no date can meet.
        if (isBudgetSpent(error)) throw error;
        break;
      }
      if (occurrence === null) break;
      chargeWork(1);
      const originalMs = instantOf(occurrence, item.tzid, calendarZone);
      if (originalMs >= window.to) break;
      if (excluded.has(originalMs)) continue;
      const override = overrides.get(originalMs);
      if (override !== undefined) {
        overrides.delete(originalMs);
        replace(originalMs, override);
        continue;
      }
      add(meeting(window, item, originalMs, originalMs + item.durationMs, originalMs));
    }
  }
  // Changed occurrences the expansion didn't reach: moved into the window from past it.
  for (const [originalMs, override] of overrides) replace(originalMs, override);
  return events;
}

/** A unit's events as ical.js parsed them: a series with its changed occurrences, or a one-off. */
interface UnitComponents {
  master: Component | null;
  readonly changed: Component[];
  readonly singles: Component[];
}

/**
 * Expands a window's meetings into `progress`, a unit at a time in the text's order (the order of
 * ./prefilter.ts's units), so a step whose work budget runs out keeps the units it finished.
 */
function expand(
  root: Component,
  calendarZone: string | null,
  from: number,
  to: number,
  progress: Progress,
): void {
  const window = { from, to };
  // Each occurrence once: the first unit to give it keeps it.
  const keys = new Set<string>();

  // Events with a UID go together; each without one is a unit of its own.
  const units = new Map<string, UnitComponents>();
  let unnamed = 0;
  for (const component of root.getAllSubcomponents("vevent")) {
    const uid = textValue(component, "uid") ?? "";
    const key = uid === "" ? `\u0000${unnamed++}` : uid;
    let unit = units.get(key);
    if (unit === undefined) {
      unit = { master: null, changed: [], singles: [] };
      units.set(key, unit);
    }
    if (component.hasProperty("recurrence-id")) {
      unit.changed.push(component);
    } else if (
      uid !== "" &&
      unit.master === null &&
      (component.hasProperty("rrule") || component.hasProperty("rdate"))
    ) {
      unit.master = component;
    } else {
      unit.singles.push(component);
    }
  }

  for (const unit of units.values()) {
    const found: (CalendarEvent | null)[] = [];
    try {
      readUnit(unit, calendarZone, window, found, progress);
    } catch (error) {
      if (isBudgetSpent(error)) throw error;
      // ical.js refused one of the unit's values: the unit is left out, the others read on.
      found.length = 0;
      progress.truncated = true;
    }
    for (const event of found) {
      if (event === null) continue;
      const key = `${event.uid}\u0000${event.recurrenceId}`;
      if (keys.has(key)) continue;
      keys.add(key);
      progress.events.push(event);
    }
    progress.done++;
  }
}

/** A unit's meetings in the window, into `found`. */
function readUnit(
  unit: UnitComponents,
  calendarZone: string | null,
  window: { readonly from: number; readonly to: number },
  found: (CalendarEvent | null)[],
  progress: Progress,
): void {
  let changed = unit.changed;
  if (unit.master !== null) {
    const master = unit.master;
    const series = withSeriesBudget(CALENDAR_SERIES_WORK, () =>
      expandSeries(master, unit.changed, calendarZone, window),
    );
    changed = [];
    // A series that spent its share is left out, with its changed occurrences.
    if (series.ok) {
      found.push(...series.value);
    } else {
      progress.truncated = true;
      progress.tooComplex = true;
    }
  }
  // One-off events, and changed occurrences of a series this calendar doesn't hold (an
  // invitation to one occurrence): each is a meeting of its own.
  for (const component of [...unit.singles, ...changed]) {
    const item = readItem(component, calendarZone);
    if (item === null) continue;
    const prop = component.getFirstProperty("recurrence-id");
    const time = timeOf(prop);
    const recurrence =
      time === null ? null : instantOf(time, param(prop, "tzid") ?? item.tzid, calendarZone);
    found.push(meeting(window, item, item.startMs, item.startMs + item.durationMs, recurrence));
  }
}

/** The first meeting not cancelled that starts at or after `now`, or null. */
export function firstUpcoming(events: readonly CalendarEvent[], now: Date): CalendarEvent | null {
  for (const event of events) {
    if (!event.cancelled && event.startsAt.getTime() >= now.getTime()) return event;
  }
  return null;
}
