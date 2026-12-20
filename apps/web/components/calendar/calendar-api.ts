// Settings → Calendar's calls to its routes (lib/calendar/routes.ts). Every failure comes back as
// the route's own fixed words, or as one of these when the route couldn't be reached.

/** What the route says about a calendar it just read. */
export interface CalendarSaved {
  readonly id: string;
  readonly meetings: number;
  readonly first: {
    readonly title: string;
    readonly startsAt: string;
    readonly endsAt: string;
  } | null;
  readonly notice: "truncated" | "too_complex" | null;
}

export type CalendarResult =
  | { readonly ok: true; readonly saved: CalendarSaved }
  | { readonly ok: false; readonly message: string };

const UNREACHABLE = "Earshot couldn’t be reached. Check your connection and try again.";

async function saved(response: Response): Promise<CalendarResult> {
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (response.ok && body && typeof body.id === "string") {
    return { ok: true, saved: body as unknown as CalendarSaved };
  }
  const message = body && typeof body.message === "string" ? body.message : UNREACHABLE;
  return { ok: false, message };
}

/** Adds a private calendar address: the route reads it once before keeping it. */
export async function addCalendarAddress(address: string): Promise<CalendarResult> {
  try {
    const response = await fetch("/api/calendar", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address }),
    });
    return await saved(response);
  } catch {
    return { ok: false, message: UNREACHABLE };
  }
}

/** Uploads an .ics file, read once. */
export async function uploadCalendarFile(file: File): Promise<CalendarResult> {
  try {
    const response = await fetch("/api/calendar/upload", {
      method: "POST",
      headers: {
        "content-type": "text/calendar",
        "x-calendar-file": encodeURIComponent(file.name),
      },
      body: file,
    });
    return await saved(response);
  } catch {
    return { ok: false, message: UNREACHABLE };
  }
}

/** Removes a calendar and its meetings. Null when it's gone, else why not. */
export async function removeCalendar(id: string): Promise<string | null> {
  try {
    const response = await fetch(`/api/calendar/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (response.ok || response.status === 404) return null;
    const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
    return typeof body?.message === "string" ? body.message : UNREACHABLE;
  } catch {
    return UNREACHABLE;
  }
}

/** Development only: syncs the viewer's addresses now. Null when done, else why not. */
export async function syncCalendarsNow(): Promise<string | null> {
  try {
    const response = await fetch("/api/internal/calendar-sync", { method: "POST" });
    return response.ok ? null : "The sync didn’t run. Try again.";
  } catch {
    return UNREACHABLE;
  }
}
