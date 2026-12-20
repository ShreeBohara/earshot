// The sample calendar (Phase 7 WP5a): fixtures/sample-calendar.ics, a week of meetings with the
// sample account histories' companies (Atlas Freight, Acme Dynamics, Globelex Systems, Summit
// Ridge Medical), recurring and one-off, in two time zones and a third that changes to daylight
// time mid-week, an internal meeting that matches nothing, and the events the parser skips.
//
// Its dates are written for the day its X-EARSHOT-SAMPLE-ANCHOR line names. Loading it moves every
// date by whole days so that day is today (UTC): the meetings are always tomorrow and later this
// week. `you@your-team.example` becomes the viewer, and the rest of `your-team.example` their
// colleagues at the viewer's own domain, unless that's a free-mail domain.
import { addressDomain, calendarAddress } from "./email";
import { isFreeMail } from "./freemail";
import { dateOf, ruleParts, splitLine, unfoldLines } from "./ics";

export const SAMPLE_ANCHOR_PROPERTY = "X-EARSHOT-SAMPLE-ANCHOR";
export const SAMPLE_TEAM_DOMAIN = "your-team.example";
export const SAMPLE_VIEWER = `you@${SAMPLE_TEAM_DOMAIN}`;

const DAY_MS = 86_400_000;
/** The properties whose values are dates or lists of dates. */
const DATED = new Set(["DTSTART", "DTEND", "RECURRENCE-ID", "EXDATE", "RDATE"]);

function dayMs(day: string): number {
  return Date.UTC(Number(day.slice(0, 4)), Number(day.slice(4, 6)) - 1, Number(day.slice(6, 8)));
}

function formatDay(ms: number): string {
  const date = new Date(ms);
  return `${String(date.getUTCFullYear()).padStart(4, "0")}${String(date.getUTCMonth() + 1).padStart(2, "0")}${String(date.getUTCDate()).padStart(2, "0")}`;
}

/** A DATE or DATE-TIME value moved by `days` days, its time of day kept. */
function shiftValue(value: string, days: number): string {
  const day = dateOf(value);
  return day === null ? value : `${formatDay(dayMs(day) + days * DAY_MS)}${value.trim().slice(8)}`;
}

/**
 * The sample calendar as of `now`, for a viewer whose address is `viewerEmail`. Throws if the
 * fixture has lost its anchor line.
 */
export function sampleCalendar(
  fixture: string,
  options: { readonly now: Date; readonly viewerEmail?: string | null },
): string {
  const lines = unfoldLines(fixture);
  let anchor: string | null = null;
  for (const line of lines) {
    const parsed = splitLine(line);
    if (parsed?.name === SAMPLE_ANCHOR_PROPERTY) anchor = dateOf(parsed.value);
  }
  if (anchor === null) throw new Error("The sample calendar has no anchor date.");
  const today = formatDay(options.now.getTime());
  const days = Math.round((dayMs(today) - dayMs(anchor)) / DAY_MS);

  const viewer = calendarAddress(options.viewerEmail ?? null);
  const viewerDomain = viewer === null ? null : addressDomain(viewer);
  const teamDomain = viewerDomain !== null && !isFreeMail(viewerDomain) ? viewerDomain : null;

  const out: string[] = [];
  for (const line of lines) {
    let next = line;
    const parsed = splitLine(line);
    if (parsed !== null && DATED.has(parsed.name)) {
      const value = parsed.value
        .split(",")
        .map((part) => shiftValue(part, days))
        .join(",");
      next = `${parsed.name}${parsed.params === "" ? "" : `;${parsed.params}`}:${value}`;
    } else if (parsed !== null && parsed.name === "RRULE") {
      const parts = ruleParts(parsed.value);
      const until = parts.get("UNTIL");
      if (until !== undefined) parts.set("UNTIL", shiftValue(until, days));
      next = `RRULE:${[...parts].map(([key, value]) => `${key}=${value}`).join(";")}`;
    } else if (parsed !== null && parsed.name === SAMPLE_ANCHOR_PROPERTY) {
      next = `${SAMPLE_ANCHOR_PROPERTY}:${today}`;
    }
    if (viewer !== null) next = next.replaceAll(SAMPLE_VIEWER, viewer);
    if (teamDomain !== null) next = next.replaceAll(`@${SAMPLE_TEAM_DOMAIN}`, `@${teamDomain}`);
    out.push(next);
  }
  return `${out.join("\r\n")}\r\n`;
}
