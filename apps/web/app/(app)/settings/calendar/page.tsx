import { listCalendarFeeds } from "@earshot/db";
import type { Metadata } from "next";
import { CalendarSettings } from "@/components/calendar/calendar-settings";
import { hasCrmConnection } from "@/lib/accounts/load";
import { MODE } from "@/lib/auth/config";
import { requireViewer, withViewerTenant } from "@/lib/auth/viewer";
import { CALENDAR_COPY } from "@/lib/calendar/copy";
import { listUpcomingMeetings } from "@/lib/calendar/meetings";
import { meetingReader } from "@/lib/calendar/reader";

export const metadata: Metadata = { title: "Calendar · Settings · Earshot" };

const DAY_MS = 86_400_000;
/** How many of the next two weeks' meetings the page lists. */
const MEETINGS_SHOWN = 8;

/** The viewer's calendars and their next meetings, each with its account (Phase 7 WP5a). */
export default async function CalendarSettingsPage() {
  const viewer = await requireViewer("/settings/calendar");
  const reader = await meetingReader(viewer);
  const now = new Date();
  const { feeds, meetings, connected } = await withViewerTenant(
    async (tx) => ({
      feeds: await listCalendarFeeds(tx),
      meetings: await listUpcomingMeetings(tx, reader, {
        from: now,
        to: new Date(now.getTime() + 14 * DAY_MS),
        limit: MEETINGS_SHOWN,
      }),
      connected: await hasCrmConnection(tx, viewer.workspaceId),
    }),
    viewer,
  );
  return (
    <div className="grid max-w-2xl gap-8">
      <header className="grid gap-2">
        <h1 className="font-serif text-4xl tracking-tight">{CALENDAR_COPY.title}</h1>
        <p className="max-w-prose text-pretty text-muted-foreground">{CALENDAR_COPY.intro}</p>
      </header>
      <CalendarSettings
        feeds={feeds}
        meetings={meetings}
        now={now.toISOString()}
        development={MODE === "development"}
        sampleOffered={!connected}
      />
    </div>
  );
}
