"use client";

import { useSyncExternalStore } from "react";
import { clockLabel, dayLabel, dayTimeLabel } from "@/lib/accounts/copy";

const noSubscription = () => () => {};

/** False while the server's HTML is hydrating, true after: the viewer's time zone is known. */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
}

const FORMATS = { day: dayLabel, dayTime: dayTimeLabel, clock: clockLabel } as const;

/**
 * A time in the viewer's own zone ("Feb 23, 2027"), in a <time> element. The server can't know the
 * zone, so it renders the time in UTC, said so, and the page swaps it in as it hydrates (as the
 * inbox does).
 */
export function LocalTime({ iso, format }: { iso: string; format: keyof typeof FORMATS }) {
  const hydrated = useHydrated();
  const words = FORMATS[format](iso, !hydrated);
  return <time dateTime={iso}>{hydrated ? words : `${words} UTC`}</time>;
}
