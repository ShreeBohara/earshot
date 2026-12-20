// Development only: how `next dev`, which runs in Node, fetches calendar addresses. Production
// builds compile this out (lib/calendar/fetcher.ts), and scripts/check-worker-bundle.mjs fails the
// build if it reaches the Worker.
import { nodeCalendarFetch } from "@earshot/calendar/node";
import { answerFakeCalendar, isFakeCalendarHost } from "./fake-host";

/**
 * `@earshot/calendar/node`'s fetch, which resolves the name itself and connects only to the
 * public addresses it checked; except that names under `.example`, which are reserved and never
 * resolve (RFC 2606), are answered here by a fake calendar host, so addresses can be tried, and
 * tested end to end, with no calendar and no network.
 */
export function devCalendarFetch(): (request: Request) => Promise<Response> {
  const node = nodeCalendarFetch();
  return (request) =>
    isFakeCalendarHost(new URL(request.url).hostname) ? answerFakeCalendar(request) : node(request);
}
