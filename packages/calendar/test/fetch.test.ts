import { afterEach, describe, expect, it, vi } from "vitest";
import { type CalendarFetchResult, fetchCalendar } from "../src/fetch";

// The calendar address under test, assembled at run time: a host, and a path that stands in for
// a provider's secret.
const host = ["calendar", "example", "com"].join(".");
const secret = `private-${"5e".repeat(16)}`;
const address = `https://${host}/ical/${secret}/basic.ics`;
const CALENDAR = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n";

type Handler = (request: Request) => Response | Promise<Response>;

/** A fetch that answers from `handler` and records every request. */
function fakeFetch(handler: Handler) {
  const requests: Request[] = [];
  const fetch = vi.fn(async (request: Request) => {
    requests.push(request);
    return handler(request);
  });
  return { fetch, requests };
}

const calendarResponse = (body: BodyInit | null = CALENDAR, headers: HeadersInit = {}) =>
  new Response(body, { status: 200, headers: { "content-type": "text/calendar", ...headers } });

/** A body of `chunks` chunks of `size` bytes, or endless; it notes when it is cancelled. */
function stream(size: number, chunks = Number.POSITIVE_INFINITY) {
  let sent = 0;
  const state = { cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= chunks) {
        controller.close();
        return;
      }
      sent++;
      controller.enqueue(
        new TextEncoder().encode(sent === 1 ? "BEGIN:VCALENDAR\r\n" : "X".repeat(size)),
      );
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { body, state };
}

/** Everything a result says, as text: what a log line or an API response could carry. */
const said = (result: CalendarFetchResult) => JSON.stringify(result);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fetchCalendar", () => {
  it("fetches a calendar with no credentials, no referrer, and manual redirects", async () => {
    const { fetch, requests } = fakeFetch(() =>
      calendarResponse(CALENDAR, {
        etag: '"v1"',
        "last-modified": "Tue, 01 Dec 2026 10:00:00 GMT",
      }),
    );
    const result = await fetchCalendar(address, { fetch });
    expect(result).toEqual({
      status: "ok",
      text: CALENDAR,
      etag: '"v1"',
      lastModified: "Tue, 01 Dec 2026 10:00:00 GMT",
    });
    const [request] = requests;
    expect(request?.url).toBe(address);
    expect(request?.method).toBe("GET");
    expect(request?.redirect).toBe("manual");
    expect(request?.credentials).toBe("omit");
    expect(request?.referrerPolicy).toBe("no-referrer");
    expect(request?.headers.get("cookie")).toBeNull();
    expect(request?.headers.get("authorization")).toBeNull();
    expect(request?.headers.get("if-none-match")).toBeNull();
  });

  it("reads webcal:// as https://", async () => {
    const { fetch, requests } = fakeFetch(() => calendarResponse());
    await fetchCalendar(address.replace("https://", "webcal://"), { fetch });
    expect(requests[0]?.url).toBe(address);
  });

  it.each([["text/calendar; charset=utf-8"], ["TEXT/PLAIN"], ["application/octet-stream"]])(
    "accepts the content type %s",
    async (type) => {
      const { fetch } = fakeFetch(() => calendarResponse(CALENDAR, { "content-type": type }));
      expect((await fetchCalendar(address, { fetch })).status).toBe("ok");
    },
  );

  it("accepts a byte-order mark and blank lines before the calendar", async () => {
    const { fetch } = fakeFetch(() => calendarResponse(`\uFEFF\r\n${CALENDAR}`));
    expect((await fetchCalendar(address, { fetch })).status).toBe("ok");
  });

  it("asks conditionally with the last validators, and keeps the events on 304", async () => {
    const { fetch, requests } = fakeFetch(() => new Response(null, { status: 304 }));
    const result = await fetchCalendar(address, {
      fetch,
      etag: '"v1"',
      lastModified: "Tue, 01 Dec 2026 10:00:00 GMT",
    });
    expect(result).toEqual({ status: "not_modified" });
    expect(requests[0]?.headers.get("if-none-match")).toBe('"v1"');
    expect(requests[0]?.headers.get("if-modified-since")).toBe("Tue, 01 Dec 2026 10:00:00 GMT");
  });

  it("drops validators it couldn't send back, and treats an unasked-for 304 as an error", async () => {
    const { fetch, requests } = fakeFetch(() => new Response(null, { status: 304 }));
    const result = await fetchCalendar(address, { fetch, etag: '"v1"\r\nx-evil: 1' });
    expect(requests[0]?.headers.get("if-none-match")).toBeNull();
    expect(result).toEqual({ status: "error", code: "http_status", httpStatus: 304 });
  });

  it("follows up to three redirects, checking each", async () => {
    let hops = 0;
    const { fetch, requests } = fakeFetch((request) => {
      hops++;
      if (hops <= 3) {
        return new Response(null, {
          status: hops === 2 ? 301 : 302,
          headers: {
            location: hops === 3 ? "/relative/feed.ics" : `https://cdn${hops}.example.net/f.ics`,
          },
        });
      }
      expect(request.url).toBe("https://cdn2.example.net/relative/feed.ics");
      return calendarResponse();
    });
    expect((await fetchCalendar(address, { fetch })).status).toBe("ok");
    expect(requests).toHaveLength(4);
    for (const request of requests) expect(request.redirect).toBe("manual");
  });

  it("refuses a fourth redirect", async () => {
    let hop = 0;
    const { fetch, requests } = fakeFetch(
      () =>
        new Response(null, {
          status: 307,
          headers: { location: `https://hop${++hop}.example.net/` },
        }),
    );
    expect(await fetchCalendar(address, { fetch })).toEqual({
      status: "error",
      code: "too_many_redirects",
    });
    expect(requests).toHaveLength(4);
  });

  it.each([
    ["http", "http://calendar.example.net/feed.ics"],
    ["a private address", "https://10.1.2.3/feed.ics"],
    ["the metadata address", "https://169.254.169.254/latest/meta-data/"],
    ["a decimal address", "https://2130706433/feed.ics"],
    ["IPv6 loopback", "https://[::1]/feed.ics"],
    ["localhost", "https://localhost/feed.ics"],
    ["an internal name", "https://metadata.google.internal/computeMetadata/v1/"],
    ["a port", "https://calendar.example.net:8080/feed.ics"],
    ["user info", "https://user:pw@calendar.example.net/feed.ics"],
    ["another scheme", "file:///etc/passwd"],
    ["nowhere", ""],
  ])("refuses a redirect to %s without fetching it", async (_, location) => {
    const { fetch, requests } = fakeFetch(
      () => new Response(null, { status: 302, headers: location ? { location } : {} }),
    );
    expect(await fetchCalendar(address, { fetch })).toEqual({
      status: "error",
      code: "redirect_refused",
    });
    expect(requests).toHaveLength(1);
  });

  it.each([
    [404, "http_status"],
    [401, "http_status"],
    [500, "http_status"],
  ])("reports an answer of %i with its status, never its body", async (status, code) => {
    const { fetch } = fakeFetch(
      () => new Response(`provider error page mentioning ${address}`, { status }),
    );
    const result = await fetchCalendar(address, { fetch });
    expect(result).toEqual({ status: "error", code, httpStatus: status });
    expect(said(result)).not.toContain("provider error page");
  });

  it("refuses a body declared larger than the cap without reading it", async () => {
    const { body, state } = stream(1024);
    const { fetch } = fakeFetch(() =>
      calendarResponse(body, { "content-length": String(3 * 1024 * 1024) }),
    );
    expect(await fetchCalendar(address, { fetch })).toEqual({ status: "error", code: "too_large" });
    expect(state.cancelled).toBe(true);
  });

  it("stops reading a body that grows past the cap", async () => {
    const { body, state } = stream(64 * 1024);
    const { fetch } = fakeFetch(() => calendarResponse(body));
    expect(await fetchCalendar(address, { fetch })).toEqual({ status: "error", code: "too_large" });
    expect(state.cancelled).toBe(true);
  });

  it("reads a body up to the cap", async () => {
    const { body } = stream(1024, 10);
    const { fetch } = fakeFetch(() => calendarResponse(body));
    const result = await fetchCalendar(address, { fetch, maxBytes: 64 * 1024 });
    expect(result.status).toBe("ok");
  });

  it("gives up on a body still arriving at the deadline", async () => {
    const state = { cancelled: false };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("BEGIN:VCALENDAR\r\n"));
      },
      pull() {
        // The rest never comes.
        return new Promise(() => {});
      },
      cancel() {
        state.cancelled = true;
      },
    });
    const { fetch } = fakeFetch(() => calendarResponse(body));
    const started = Date.now();
    expect(await fetchCalendar(address, { fetch, timeoutMs: 50 })).toEqual({
      status: "error",
      code: "timeout",
    });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(state.cancelled).toBe(true);
  });

  it("gives up on an address that doesn't answer by the deadline, and aborts it", async () => {
    let signal: AbortSignal | undefined;
    const { fetch } = fakeFetch((request) => {
      signal = request.signal;
      return new Promise(() => {});
    });
    expect(await fetchCalendar(address, { fetch, timeoutMs: 50 })).toEqual({
      status: "error",
      code: "timeout",
    });
    expect(signal?.aborted).toBe(true);
  });

  it("counts redirects against the same deadline", async () => {
    const { fetch } = fakeFetch(
      () =>
        new Promise<Response>((resolve) =>
          setTimeout(
            () => resolve(new Response(null, { status: 302, headers: { location: address } })),
            30,
          ),
        ),
    );
    expect(await fetchCalendar(address, { fetch, timeoutMs: 80 })).toEqual({
      status: "error",
      code: "timeout",
    });
  });

  it("reports an unreachable address", async () => {
    const { fetch } = fakeFetch(() => {
      throw new TypeError(`fetch failed for ${address}`);
    });
    const result = await fetchCalendar(address, { fetch });
    expect(result).toEqual({ status: "error", code: "unreachable" });
  });

  it.each([
    ["text/html", "<html>sign in</html>"],
    ["application/json", "{}"],
    ["", CALENDAR],
  ])("refuses the content type %j", async (type, text) => {
    // Bytes, so the Response adds no content type of its own.
    const body = new TextEncoder().encode(text);
    const { fetch } = fakeFetch(
      () => new Response(body, { status: 200, headers: type ? { "content-type": type } : {} }),
    );
    expect(await fetchCalendar(address, { fetch })).toEqual({
      status: "error",
      code: "wrong_type",
    });
  });

  it("refuses a body that isn't a calendar", async () => {
    const { fetch } = fakeFetch(() => calendarResponse("<html>Sign in to continue</html>"));
    expect(await fetchCalendar(address, { fetch })).toEqual({
      status: "error",
      code: "not_calendar",
    });
  });

  it("refuses an address the guard refuses, without fetching", async () => {
    const { fetch } = fakeFetch(() => calendarResponse());
    expect(await fetchCalendar("http://127.0.0.1/feed.ics", { fetch })).toEqual({
      status: "error",
      code: "invalid_address",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("never puts the address in a result or a log line", async () => {
    const logs = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "info"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "debug"),
    ];
    const handlers: Handler[] = [
      () => calendarResponse(),
      () => new Response(`no such calendar: ${address}`, { status: 404 }),
      () => new Response(null, { status: 302, headers: { location: `http://${host}/${secret}` } }),
      () => calendarResponse(`<p>${address}</p>`, { "content-type": "text/html" }),
      () => calendarResponse(`not a calendar ${address}`),
      () => {
        throw new Error(`connect ECONNREFUSED ${address}`);
      },
    ];
    for (const handler of handlers) {
      const { fetch } = fakeFetch(handler);
      const result = await fetchCalendar(address, { fetch });
      expect(said(result)).not.toContain(host);
      expect(said(result)).not.toContain(secret);
    }
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });
});
