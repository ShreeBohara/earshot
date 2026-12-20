// The sample calendar (Phase 7 WP5a): @earshot/calendar's fixture, a week of meetings with the
// sample account histories' four companies, moved so its meetings are tomorrow and later this
// week, with the viewer on the invitations. Settings → Data loads it as the viewer's sample
// calendar, after the demo CRM it matches against.
import { parseCalendar } from "@earshot/calendar";
import { sampleCalendar } from "@earshot/calendar/sample";
import { type AddCalendarResult, saveCalendarFile } from "@earshot/db";
import type { TenantTx } from "../auth/viewer";

export const SAMPLE_CALENDAR_HINT = "Sample calendar";

/**
 * Stores the sample calendar as of `now` as the viewer's one sample calendar: added the first
 * time, its meetings replaced (their ids kept) after. `fixture` is the .ics file's text.
 */
export async function loadSampleCalendar(
  tx: TenantTx,
  options: { readonly fixture: string; readonly now: Date; readonly viewerEmail: string },
): Promise<{ readonly result: AddCalendarResult; readonly meetings: number }> {
  const text = sampleCalendar(options.fixture, options);
  const read = parseCalendar(text, { now: options.now });
  if (!read.ok) throw new Error("The sample calendar didn't parse");
  const result = await saveCalendarFile(tx, {
    kind: "sample",
    hint: SAMPLE_CALENDAR_HINT,
    read,
    now: options.now,
  });
  return { result, meetings: read.events.filter((event) => !event.cancelled).length };
}
