import { withViewer } from "@/lib/auth/viewer";
import { calendarRouteDeps } from "@/lib/calendar/deps";
import { removeCalendarRoute } from "@/lib/calendar/routes";

export const dynamic = "force-dynamic";
export const DELETE = withViewer<{ params: Promise<{ id: string }> }>(
  async (viewer, request, { params }) =>
    removeCalendarRoute(viewer, request, calendarRouteDeps(), (await params).id),
);
