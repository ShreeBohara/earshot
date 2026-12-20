"use client";

import { Button } from "@earshot/ui/components/button";
import { toast } from "@earshot/ui/components/toast";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { SettingsSection } from "@/components/settings-section";
import { CALENDAR_COPY } from "@/lib/calendar/copy";
import { AddCalendar } from "./add-calendar";
import {
  addCalendarAddress,
  removeCalendar,
  syncCalendarsNow,
  uploadCalendarFile,
} from "./calendar-api";
import { CalendarFeedRow } from "./feed-row";
import { MeetingList } from "./meeting-list";
import { SampleCalendarButton } from "./sample-calendar-button";
import type { CalendarFeedSummary, Meeting } from "./types";

/**
 * Settings → Calendar (Phase 7 WP5a): the viewer's calendars and how each last synced, adding an
 * address or uploading a file, and their next meetings with the accounts they match. Changes go
 * through the calendar routes, then the page's server data is read again.
 */
export function CalendarSettings({
  feeds,
  meetings,
  now,
  development,
  sampleOffered,
}: {
  feeds: readonly CalendarFeedSummary[];
  meetings: readonly Meeting[];
  /** The server's clock when it read these. */
  now: string;
  /** Under `next dev`, which has no cron: offers "Sync now". */
  development: boolean;
  /** False when a CRM is connected: the sample calendar needs the demo CRM. */
  sampleOffered: boolean;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [syncing, setSyncing] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const refresh = () => startTransition(() => router.refresh());
  const addresses = feeds.some((feed) => feed.kind === "ics_url");

  async function remove(id: string): Promise<string | null> {
    const failure = await removeCalendar(id);
    if (failure === null) {
      toast.add({ title: "Removed the calendar and its meetings.", type: "success" });
      // The row goes with the refresh: focus moves to its list's heading, not to the page.
      heading.current?.focus();
      refresh();
    }
    return failure;
  }

  async function syncNow() {
    if (syncing) return;
    setSyncing(true);
    const failure = await syncCalendarsNow();
    setSyncing(false);
    toast.add(
      failure === null
        ? { title: "Synced your calendar addresses.", type: "success" }
        : { title: failure, type: "error" },
    );
    refresh();
  }

  return (
    <div className="grid gap-10">
      <section aria-labelledby="calendar-list" className="grid gap-4">
        <h2
          id="calendar-list"
          ref={heading}
          tabIndex={-1}
          className="rounded-sm font-medium text-base outline-none focus-visible:focus-ring"
        >
          {CALENDAR_COPY.listTitle}
        </h2>
        {feeds.length === 0 ? (
          <div className="flex flex-col gap-3 rounded-xl border border-dashed p-6">
            <p className="max-w-prose text-pretty text-muted-foreground text-sm">
              {sampleOffered
                ? CALENDAR_COPY.noCalendars
                : "No calendars yet. Add your calendar’s private address below, or upload a file."}
            </p>
            {sampleOffered && (
              <div>
                <SampleCalendarButton />
              </div>
            )}
          </div>
        ) : (
          <ul className="divide-y rounded-xl border bg-card text-card-foreground">
            {feeds.map((feed) => (
              <CalendarFeedRow key={feed.id} feed={feed} now={now} onRemove={remove} />
            ))}
          </ul>
        )}
        {development && addresses && (
          <div>
            <Button
              variant="ghost"
              size="sm"
              aria-disabled={syncing || undefined}
              className="aria-disabled:opacity-50"
              onClick={syncNow}
            >
              {syncing ? "Syncing…" : "Sync now (development)"}
            </Button>
          </div>
        )}
      </section>

      <SettingsSection id="calendar-add" title={CALENDAR_COPY.addTitle}>
        <AddCalendar onAdd={addCalendarAddress} onUpload={uploadCalendarFile} onSaved={refresh} />
      </SettingsSection>

      <SettingsSection
        id="calendar-meetings"
        title={CALENDAR_COPY.meetingsTitle}
        description="Each meeting’s account, from its attendees’ email addresses: a CRM contact’s address first, then a company’s domain. Your colleagues never count."
      >
        <MeetingList meetings={meetings} />
      </SettingsSection>
    </div>
  );
}
