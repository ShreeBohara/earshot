import { withViewer } from "@/lib/auth/viewer";
import { calendarRouteDeps } from "@/lib/calendar/deps";
import { syncCalendarsNowRoute } from "@/lib/calendar/routes";

// Development only: `next dev` has no cron, so Settings → Calendar's "Sync now" runs the viewer's
// calendar syncs to the end here. Anywhere else it's a 404 (syncCalendarsNowRoute).
export const dynamic = "force-dynamic";
export const POST = withViewer((viewer, request) =>
  syncCalendarsNowRoute(viewer, request, calendarRouteDeps()),
);
