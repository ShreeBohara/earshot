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
import ICAL from "ical.js";
import { calendarAddress } from "./email";
import { prefilterCalendar, windowCalendarText } from "./prefilter";
import { lowerAscii, plainText, upperAscii } from "./text";
import { wallTimeToUtc } from "./zones";

type Component = InstanceType<typeof ICAL.Component>;
type Property = InstanceType<typeof ICAL.Property>;
type Time = InstanceType<typeof ICAL.Time>;

const DAY_MS = 86_400_000;
/** The window: from a day before now to 14 days after it. */
export const CALENDAR_PAST_MS = DAY_MS;
export const CALENDAR_AHEAD_MS = 14 * DAY_MS;
/** The most meetings kept per feed and window. */
export const CALENDAR_MAX_EVENTS = 500;
/** The most cancelled occurrences kept besides. */
export const CALENDAR_MAX_CANCELLED = 100;
/** The most occurrences one series may be stepped through, and all of them together. */
const MAX_SERIES_STEPS = 1_000;
const MAX_STEPS = 20_000;
/**
 * How much of a window's events (bytes of their text) one step of a sync parses: at most about
 * 4 ms of CPU once the parser is warm, measured on the largest calendar (docs/adr/0060).
 */
export const CALENDAR_STEP_BYTES = 16 * 1024;
const MAX_ATTENDEES = 100;
const MAX_TITLE = 200;
const MAX_LOCATION = 200;
const MAX_NAME = 100;
const MAX_ZONE = 64;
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

export type CalendarParseError = "not_calendar" | "parse_failed";

export type CalendarParseResult =
  | {
      readonly ok: true;
      /** By start, then UID. */
      readonly events: readonly CalendarEvent[];
      /** True when the window held more than the caps let through. */
      readonly truncated: boolean;
    }
  | { readonly ok: false; readonly code: CalendarParseError };

export interface CalendarWindow {
  readonly from: Date;
  readonly to: Date;
}

/** A calendar cut down to a window: what a sync keeps between its steps. */
export interface CalendarWindowText {
  /** A calendar of the window's time zones and events, compact: no descriptions or alarms. */
  readonly text: string;
  /** How many units (a series with its changed occurrences, or a one-off event) it holds. */
  readonly units: number;
  /** True when the calendar held more events near the window than Earshot reads. */
  readonly truncated: boolean;
}

export type CalendarStepResult =
  | {
      readonly ok: true;
      /** The step's meetings, before the caps: `capCalendarEvents` takes them all at the end. */
      readonly events: readonly CalendarEvent[];
      readonly truncated: boolean;
      /** The unit the next step starts at, or null when this was the last. */
      readonly next: number | null;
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
  const durationMs = Number.isFinite(endMs) && endMs > startMs ? endMs - startMs : 0;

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
/** BY parts that only pick times of day, which moving a start by whole days doesn't change. */
const TIME_PARTS = new Set(["BYHOUR", "BYMINUTE", "BYSECOND"]);

/**
 * A later start for a series that began long before the window, so expanding it doesn't step
 * through years of occurrences. A rule's pattern repeats every period: a daily rule's interval in
 * days (a week's worth when it picks weekdays), a weekly rule's interval in weeks, a monthly
 * rule's interval in months, and a yearly rule's in years. Moved by whole periods, at the same
 * wall-clock time, the start yields the series' own occurrences from there on, so its EXDATEs and
 * changed occurrences still line up; the moved start itself, which an expansion always yields
 * first, lands at least two days before the window and is never kept. A rule with a COUNT, which
 * counts from the real start, and one more frequent than daily start where they start.
 */
function fastForward(master: Component, item: Item, from: number): Time {
  const rules = master.getAllProperties("rrule");
  if (rules.length !== 1 || master.hasProperty("rdate")) return item.start;
  const rule = rules[0]?.getFirstValue();
  if (!(rule instanceof ICAL.Recur) || rule.count) return item.start;
  const interval = rule.interval > 0 ? rule.interval : 1;
  const parts = Object.entries(rule.parts)
    .filter(([, values]) => Array.isArray(values) && values.length > 0)
    .map(([name]) => name);
  // Whole days the start can move and still be two days before the window.
  const days = Math.floor((from - item.startMs) / DAY_MS) - 2;
  const shifted = item.start.clone();
  if (rule.freq === "DAILY" || rule.freq === "WEEKLY") {
    if (parts.some((name) => name !== "BYDAY" && !TIME_PARTS.has(name))) return item.start;
    const byday = rule.parts.BYDAY;
    if (byday?.some((day) => !WEEKDAYS.includes(upperAscii(day)))) return item.start;
    const period = rule.freq === "WEEKLY" || byday ? interval * 7 : interval;
    if (days < period) return item.start;
    shifted.adjust(days - (days % period), 0, 0, 0);
    return shifted;
  }
  if (rule.freq === "MONTHLY" && item.start.day <= 28) {
    // Whole months, when the start's day is in every month: the rule's interval, or whole years
    // of it when it picks months.
    const period = parts.includes("BYMONTH") ? interval * 12 : interval;
    const target = new Date(from - 3 * DAY_MS);
    let months =
      (target.getUTCFullYear() - item.start.year) * 12 +
      target.getUTCMonth() +
      1 -
      item.start.month;
    if (target.getUTCDate() < item.start.day) months -= 1;
    months -= months % period;
    if (months <= 0) return item.start;
    const index = item.start.year * 12 + item.start.month - 1 + months;
    shifted.year = Math.floor(index / 12);
    shifted.month = (index % 12) + 1;
    return shifted;
  }
  if (rule.freq === "MONTHLY" || rule.freq === "YEARLY") {
    // Whole years of the rule's interval; 29 February has no date to move to in most years.
    if (item.start.month === 2 && item.start.day === 29) return item.start;
    const years = Math.floor(days / 366);
    const shift = years - (years % interval);
    if (shift <= 0) return item.start;
    shifted.year = item.start.year + shift;
    return shifted;
  }
  return item.start;
}

/**
 * The meetings in the window `calendarWindow(now)` from a calendar's text, in one go: for a save,
 * an upload, and tests. A sync takes the same steps a few at a time (`calendarWindowText`,
 * `parseCalendarStep`, `capCalendarEvents`). Never throws: text that isn't a calendar, or that
 * ical.js can't parse, is a result.
 */
export function parseCalendar(text: string, options: { readonly now: Date }): CalendarParseResult {
  const { from, to } = windowMs(options.now);
  const filtered = prefilterCalendar(text, { from, to });
  if (filtered === null) return { ok: false, code: "not_calendar" };
  const parsed = parseWindow(filtered.text, filtered.calendarZone, from, to);
  if (!parsed.ok) return parsed;
  return capCalendarEvents(parsed.events, parsed.truncated || filtered.truncated);
}

/** A calendar cut down to the window as of `now`, for a sync to parse in steps; null if it isn't one. */
export function calendarWindowText(
  text: string,
  options: { readonly now: Date },
): CalendarWindowText | null {
  const filtered = prefilterCalendar(text, windowMs(options.now));
  if (filtered === null) return null;
  return { text: filtered.text, units: filtered.units.length, truncated: filtered.truncated };
}

/**
 * One step of a sync: the meetings of a window's units from `from`, as many as fit in `maxBytes`
 * of their text (at least one). `windowText` is `calendarWindowText(…).text`, and `now` the same
 * instant it was cut for, so every step reads the same window.
 */
export function parseCalendarStep(
  windowText: string,
  options: { readonly now: Date; readonly from: number; readonly maxBytes?: number },
): CalendarStepResult {
  const { from, to } = windowMs(options.now);
  const filtered = prefilterCalendar(windowText, { from, to });
  if (filtered === null) return { ok: false, code: "not_calendar" };
  const first = Math.max(0, Math.floor(options.from));
  const budget = options.maxBytes ?? CALENDAR_STEP_BYTES;
  const units: string[] = [];
  let bytes = 0;
  let index = first;
  for (; index < filtered.units.length; index++) {
    const unit = filtered.units[index] ?? "";
    if (units.length > 0 && bytes + unit.length > budget) break;
    units.push(unit);
    bytes += unit.length;
  }
  const next = index < filtered.units.length ? index : null;
  if (units.length === 0) return { ok: true, events: [], truncated: false, next };
  const text = windowCalendarText(filtered.calendarZone, filtered.zones, units);
  const parsed = parseWindow(text, filtered.calendarZone, from, to);
  if (!parsed.ok) return parsed;
  return { ok: true, events: parsed.events, truncated: parsed.truncated, next };
}

/**
 * A window's meetings as kept: by start, then UID, each occurrence once, at most 500 meetings and
 * 100 cancelled occurrences.
 */
export function capCalendarEvents(
  found: readonly CalendarEvent[],
  truncatedBefore = false,
): { readonly ok: true; readonly events: readonly CalendarEvent[]; readonly truncated: boolean } {
  let truncated = truncatedBefore;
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
  return { ok: true, events, truncated };
}

function windowMs(now: Date): { readonly from: number; readonly to: number } {
  const window = calendarWindow(now);
  return { from: window.from.getTime(), to: window.to.getTime() };
}

/** Parses a window's calendar text and expands its meetings; never throws. */
function parseWindow(
  text: string,
  calendarZone: string | null,
  from: number,
  to: number,
):
  | { readonly ok: true; readonly events: CalendarEvent[]; readonly truncated: boolean }
  | { readonly ok: false; readonly code: CalendarParseError } {
  let root: Component;
  try {
    const jcal: unknown = ICAL.parse(text);
    if (!Array.isArray(jcal) || jcal[0] !== "vcalendar") return { ok: false, code: "parse_failed" };
    root = new ICAL.Component(jcal);
  } catch {
    return { ok: false, code: "parse_failed" };
  }
  try {
    return { ok: true, ...expand(root, calendarZone, from, to) };
  } catch {
    return { ok: false, code: "parse_failed" };
  }
}

function expand(
  root: Component,
  calendarZone: string | null,
  from: number,
  to: number,
): { events: CalendarEvent[]; truncated: boolean } {
  let truncated = false;
  const found: CalendarEvent[] = [];
  const keys = new Set<string>();
  const emit = (item: Item, startMs: number, endMs: number, recurrenceId: string, base?: Item) => {
    if (item.allDay || startMs < from || startMs >= to) return;
    // A changed occurrence that leaves out who's invited, or its title, keeps its series'.
    const people = item.attendees.length > 0 || item.organizer !== null || !base ? item : base;
    if (people.attendees.length === 0) return;
    const cancelled = item.cancelled || (base?.cancelled ?? false);
    const uid = item.uid || base?.uid || `nouid-${fnv(`${startMs}|${item.title}`)}`;
    const key = `${uid}\u0000${recurrenceId}`;
    if (keys.has(key)) return;
    keys.add(key);
    found.push({
      uid,
      recurrenceId,
      startsAt: new Date(startMs),
      endsAt: new Date(Math.max(endMs, startMs)),
      timeZone: item.timeZone,
      title: item.title || base?.title || "",
      location: item.location ?? base?.location ?? null,
      organizer: people.organizer,
      attendees: people.attendees,
      cancelled,
    });
  };

  const masters = new Map<string, Component>();
  const changed = new Map<string, Component[]>();
  const singles: Component[] = [];
  for (const component of root.getAllSubcomponents("vevent")) {
    const uid = textValue(component, "uid") ?? "";
    if (component.hasProperty("recurrence-id")) {
      const list = changed.get(uid);
      if (list) list.push(component);
      else changed.set(uid, [component]);
    } else if (
      uid !== "" &&
      !masters.has(uid) &&
      (component.hasProperty("rrule") || component.hasProperty("rdate"))
    ) {
      masters.set(uid, component);
    } else {
      singles.push(component);
    }
  }

  let steps = 0;
  for (const [uid, master] of masters) {
    const item = readItem(master, calendarZone);
    if (item === null || item.allDay) continue;
    // Its changed occurrences, by the instant each replaces.
    const overrides = new Map<number, Component>();
    for (const component of changed.get(uid) ?? []) {
      const prop = component.getFirstProperty("recurrence-id");
      const time = timeOf(prop);
      if (time === null || time.isDate) continue;
      overrides.set(instantOf(time, param(prop, "tzid") ?? item.tzid, calendarZone), component);
    }
    changed.delete(uid);
    const excluded = new Set<number>();
    for (const prop of master.getAllProperties("exdate")) {
      for (const value of prop.getValues()) {
        if (value instanceof ICAL.Time && !value.isDate) {
          excluded.add(instantOf(value, param(prop, "tzid") ?? item.tzid, calendarZone));
        }
      }
    }

    const expansion = new ICAL.RecurExpansion({
      component: master,
      dtstart: fastForward(master, item, from),
    });
    for (let seriesSteps = 0; ; seriesSteps++) {
      if (seriesSteps >= MAX_SERIES_STEPS || steps >= MAX_STEPS) {
        truncated = true;
        break;
      }
      let occurrence: Time | null;
      try {
        occurrence = expansion.next() ?? null;
      } catch {
        // ical.js gives up on a rule no date can meet.
        break;
      }
      if (occurrence === null) break;
      steps++;
      const originalMs = instantOf(occurrence, item.tzid, calendarZone);
      if (originalMs >= to) break;
      if (excluded.has(originalMs)) continue;
      const recurrenceId = new Date(originalMs).toISOString();
      const override = overrides.get(originalMs);
      if (override !== undefined) {
        overrides.delete(originalMs);
        const moved = readItem(override, calendarZone);
        if (moved !== null) {
          emit(moved, moved.startMs, moved.startMs + moved.durationMs, recurrenceId, item);
        }
        continue;
      }
      emit(item, originalMs, originalMs + item.durationMs, recurrenceId);
    }
    // Changed occurrences the expansion didn't reach: moved into the window from past it.
    for (const [originalMs, override] of overrides) {
      const moved = readItem(override, calendarZone);
      if (moved === null) continue;
      const recurrenceId = new Date(originalMs).toISOString();
      emit(moved, moved.startMs, moved.startMs + moved.durationMs, recurrenceId, item);
    }
  }

  // One-off events, and changed occurrences of a series this calendar doesn't hold (an invitation
  // to one occurrence): each is a meeting of its own.
  for (const component of [...singles, ...[...changed.values()].flat()]) {
    const item = readItem(component, calendarZone);
    if (item === null) continue;
    const prop = component.getFirstProperty("recurrence-id");
    const time = timeOf(prop);
    const recurrenceId =
      time === null
        ? ""
        : new Date(instantOf(time, param(prop, "tzid") ?? item.tzid, calendarZone)).toISOString();
    emit(item, item.startMs, item.startMs + item.durationMs, recurrenceId);
  }

  return { events: found, truncated };
}

/** The first meeting not cancelled that starts at or after `now`, or null. */
export function firstUpcoming(events: readonly CalendarEvent[], now: Date): CalendarEvent | null {
  for (const event of events) {
    if (!event.cancelled && event.startsAt.getTime() >= now.getTime()) return event;
  }
  return null;
}
