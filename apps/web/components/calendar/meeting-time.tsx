"use client";

import { useHydrated } from "@/components/accounts/local-time";
import { meetingWhen } from "@/lib/calendar/copy";

/**
 * When a meeting is, in the viewer's own zone. The server can't know the zone, so it renders the
 * time in UTC, said so, and the page swaps it in as it hydrates (as the account pages do).
 */
export function MeetingTime({ startsAt, endsAt }: { startsAt: string; endsAt: string }) {
  const hydrated = useHydrated();
  const words = meetingWhen(startsAt, endsAt, !hydrated);
  return <time dateTime={startsAt}>{hydrated ? words : `${words} UTC`}</time>;
}
