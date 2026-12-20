import { withViewer } from "@/lib/auth/viewer";
import { calendarRouteDeps } from "@/lib/calendar/deps";
import { addCalendarRoute } from "@/lib/calendar/routes";

export const dynamic = "force-dynamic";
export const POST = withViewer((viewer, request) =>
  addCalendarRoute(viewer, request, calendarRouteDeps()),
);
