// Time zones a calendar names without defining them. Most calendars include a VTIMEZONE for every
// TZID they use, and ical.js reads those; some name an IANA zone (`America/Chicago`) and leave the
// rules to the reader. For those, the runtime's own time zone data (Intl, in Workers and Node
// alike) turns a wall-clock time into an instant.

const formatters = new Map<string, Intl.DateTimeFormat | null>();

function formatter(zone: string): Intl.DateTimeFormat | null {
  const cached = formatters.get(zone);
  if (cached !== undefined) return cached;
  let made: Intl.DateTimeFormat | null = null;
  try {
    made = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    made = null;
  }
  // Calendars name a handful of zones; the cache never grows past a few hundred.
  if (formatters.size >= 256) formatters.clear();
  formatters.set(zone, made);
  return made;
}

/** Whether the runtime knows `zone` as an IANA time zone. */
export function isTimeZone(zone: string): boolean {
  return zone.length > 0 && zone.length <= 64 && formatter(zone) !== null;
}

/** How far `zone`'s wall clock is ahead of UTC at instant `at`, in milliseconds. */
function offsetAt(format: Intl.DateTimeFormat, at: number): number {
  const fields: Record<string, number> = {};
  for (const part of format.formatToParts(at)) {
    if (part.type !== "literal") fields[part.type] = Number(part.value);
  }
  const wall = Date.UTC(
    fields.year ?? 1970,
    (fields.month ?? 1) - 1,
    fields.day ?? 1,
    (fields.hour ?? 0) % 24,
    fields.minute ?? 0,
    fields.second ?? 0,
  );
  return wall - (at - (((at % 1000) + 1000) % 1000));
}

/** A wall-clock time, as ICS gives one. */
export interface WallTime {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

/**
 * The instant a wall-clock time in `zone` names, or null for a zone the runtime doesn't know. A
 * time in a spring-forward gap reads with the offset before the change; one repeated in the fall
 * reads as its first.
 */
export function wallTimeToUtc(time: WallTime, zone: string): number | null {
  const format = formatter(zone);
  if (!format) return null;
  const wall = Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute, time.second);
  const first = wall - offsetAt(format, wall);
  return wall - offsetAt(format, first);
}
