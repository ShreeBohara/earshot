import "server-only";

/** Sends one of the calendar fetch's requests (`@earshot/calendar`'s `fetchCalendar`). */
export type CalendarFetcher = (request: Request) => Promise<Response>;

/**
 * The fetch that reads calendar addresses (docs/adr/0060). In the Worker it's workerd's own
 * fetch, passed explicitly: a Worker's fetch can't reach private or internal addresses, whatever a
 * pasted address's name resolves to. Under `next dev`, which runs in Node, whose fetch can, it's
 * the development module's (./dev/fetch.ts): `@earshot/calendar/node`'s fetch, which connects
 * only to public addresses it has checked, and a fake calendar host for `.example` names, which
 * never resolve. Never Node's global fetch.
 */
export async function calendarFetcher(): Promise<CalendarFetcher> {
  if (process.env.NODE_ENV === "development") {
    const { devCalendarFetch } = await import("./dev/fetch");
    return devCalendarFetch();
  }
  return (request) => globalThis.fetch(request);
}
