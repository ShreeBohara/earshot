"use client";

import { Button } from "@earshot/ui/components/button";
import { useEffect, useRef, useState } from "react";
import { CALENDAR_COPY, feedStatus, kindWords } from "@/lib/calendar/copy";
import type { CalendarFeedSummary } from "./types";

/**
 * One of the viewer's calendars in Settings → Calendar: its hint (never its address), what kind
 * it is, when it was last read, and what went wrong if anything did, in fixed words. Removing it
 * asks first, in place: its meetings go with it.
 */
export function CalendarFeedRow({
  feed,
  now,
  onRemove,
}: {
  feed: CalendarFeedSummary;
  /** The server's clock, so "5 minutes ago" reads the same before and after hydration. */
  now: string;
  /** Removes the calendar: null once it's gone, else why not. */
  onRemove: (id: string) => Promise<string | null>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const keep = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const status = feedStatus(feed, now);

  useEffect(() => {
    if (confirming) keep.current?.focus();
  }, [confirming]);

  function cancel() {
    if (pending) return;
    setConfirming(false);
    setError("");
    requestAnimationFrame(() => trigger.current?.focus());
  }

  async function remove() {
    if (pending) return;
    setPending(true);
    setError("");
    const failure = await onRemove(feed.id);
    setPending(false);
    if (failure !== null) setError(failure);
  }

  return (
    <li data-slot="calendar-feed" className="grid gap-3 px-4 py-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 className="wrap-anywhere font-medium">{feed.hint}</h3>
          <p className="text-muted-foreground text-sm">
            {kindWords(feed.kind)} · {status.line}
          </p>
        </div>
        <div hidden={confirming}>
          <Button ref={trigger} variant="outline" size="sm" onClick={() => setConfirming(true)}>
            Remove<span className="sr-only"> {feed.hint}</span>
          </Button>
        </div>
      </div>
      {status.problem !== null && (
        <p className="text-pretty text-destructive text-sm">{status.problem}</p>
      )}
      {status.notice !== null && (
        <p className="text-pretty text-muted-foreground text-sm">{status.notice}</p>
      )}
      {confirming && (
        <fieldset
          aria-label="Confirm removal"
          className="grid gap-3 border-t pt-3 text-sm motion-safe:fade-in motion-safe:animate-in motion-safe:duration-200"
        >
          <p className="text-pretty">{CALENDAR_COPY.removeConfirm}</p>
          {error !== "" && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              ref={keep}
              variant="outline"
              size="sm"
              aria-disabled={pending || undefined}
              className="aria-disabled:opacity-50"
              onClick={cancel}
              onKeyDown={(event) => {
                if (event.key === "Escape") cancel();
              }}
            >
              Keep calendar
            </Button>
            <Button
              variant="destructive"
              size="sm"
              aria-disabled={pending || undefined}
              className="aria-disabled:opacity-50"
              onClick={remove}
              onKeyDown={(event) => {
                if (event.key === "Escape") cancel();
              }}
            >
              {pending ? "Removing…" : "Remove calendar"}
            </Button>
          </div>
          <span className="sr-only" role="status">
            {pending ? "Removing the calendar." : ""}
          </span>
        </fieldset>
      )}
    </li>
  );
}
