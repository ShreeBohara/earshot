// Fetching a private calendar address (Phase 7 WP5a, docs/adr/0060), with the guards of
// ./guard.ts on the address and on every redirect: manual redirects, at most three; one 10-second
// deadline over the whole exchange, body included; a body streamed and abandoned past 2 MB; a
// calendar's content type and first line; no credentials and no referrer; and a conditional GET
// with the validators of the last fetch. A result never carries the address, and never the
// provider's body on an error.
//
// The caller passes `fetch`, which decides which addresses a name may connect to: in a Worker,
// workerd's own (`globalThis.fetch`), which can't reach private or internal addresses whatever a
// name resolves to; under Node, `nodeCalendarFetch` (`@earshot/calendar/node`), which resolves
// the name itself and connects only to the public addresses it checked, so DNS rebinding finds no
// gap; in tests, a fake, so they never reach the network. Never Node's global fetch.
import { checkCalendarUrl, parseCalendarAddress } from "./guard";
import { looksLikeCalendar } from "./ics";
import { lowerAscii } from "./text";

export const CALENDAR_FETCH_TIMEOUT_MS = 10_000;
export const CALENDAR_MAX_BYTES = 2 * 1024 * 1024;
export const CALENDAR_MAX_REDIRECTS = 3;
/** The longest ETag or Last-Modified kept for the next conditional request. */
const MAX_VALIDATOR = 256;

/** Content types a calendar arrives as. Servers that don't know .ics send the last two. */
const CALENDAR_TYPES = new Set(["text/calendar", "text/plain", "application/octet-stream"]);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** Why a fetch failed: fixed codes, which the settings page words (and an HTTP status). */
export type CalendarFetchError =
  | "invalid_address"
  | "redirect_refused"
  | "too_many_redirects"
  | "unreachable"
  | "timeout"
  | "http_status"
  | "too_large"
  | "wrong_type"
  | "not_calendar";

export type CalendarFetchResult =
  | {
      readonly status: "ok";
      readonly text: string;
      readonly etag: string | null;
      readonly lastModified: string | null;
    }
  /** The calendar hasn't changed since the validators given (304). */
  | { readonly status: "not_modified" }
  | {
      readonly status: "error";
      readonly code: CalendarFetchError;
      /** For `http_status`: the status the address answered with. */
      readonly httpStatus?: number;
    };

export interface CalendarFetchOptions {
  /**
   * Sends one request: workerd's `globalThis.fetch` in a Worker, `nodeCalendarFetch()` under
   * Node, a fake in tests.
   */
  readonly fetch: (request: Request) => Promise<Response>;
  /** The last fetch's validators, for a conditional GET. */
  readonly etag?: string | null;
  readonly lastModified?: string | null;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

/** A validator header as it may be sent back: printable ASCII, not too long; otherwise none. */
function validator(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_VALIDATOR) return null;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return null;
  }
  return trimmed;
}

/** The media type of a Content-Type header, in lower case, without its parameters. */
function mediaType(header: string | null): string {
  if (header === null) return "";
  const semicolon = header.indexOf(";");
  return lowerAscii((semicolon < 0 ? header : header.slice(0, semicolon)).trim());
}

const fail = (code: CalendarFetchError, httpStatus?: number): CalendarFetchResult =>
  httpStatus === undefined ? { status: "error", code } : { status: "error", code, httpStatus };

/**
 * Fetches a calendar address. `address` is a user's input (read by `parseCalendarAddress`, so
 * `webcal://` works) or a URL already read. Never throws: every failure is a result.
 */
export async function fetchCalendar(
  address: string | URL,
  options: CalendarFetchOptions,
): Promise<CalendarFetchResult> {
  const first =
    typeof address === "string" ? parseCalendarAddress(address) : checkCalendarUrl(address);
  if (!first.ok) return fail("invalid_address");
  const timeoutMs = options.timeoutMs ?? CALENDAR_FETCH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? CALENDAR_MAX_BYTES;
  const controller = new AbortController();
  // Null until set: workerd's types take `number | null`, Node's and the DOM's `undefined` too.
  let timer: ReturnType<typeof setTimeout> | null = null;
  // One deadline for the whole exchange: every request, every redirect, and every read.
  const deadline = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("timeout");
    }, timeoutMs);
  });
  const headers: Record<string, string> = {
    accept: "text/calendar, text/plain;q=0.8, application/octet-stream;q=0.5",
    "user-agent": "Earshot-Calendar/1.0",
  };
  const etag = validator(options.etag ?? null);
  const lastModified = validator(options.lastModified ?? null);
  if (etag) headers["if-none-match"] = etag;
  if (lastModified) headers["if-modified-since"] = lastModified;

  let url = first.url;
  try {
    for (let redirects = 0; ; redirects++) {
      // Built as a plain object and then asserted: Workers' RequestInit type omits `credentials`
      // and `referrerPolicy`, which workerd accepts and ignores (it has no cookies or referrer to
      // send), and which Node's fetch honours.
      const init = {
        method: "GET",
        headers,
        redirect: "manual",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal: controller.signal,
      };
      let response: Response | "timeout";
      try {
        const sent = Promise.resolve(options.fetch(new Request(url.href, init as RequestInit)));
        // Settled either way, so a request still running past the deadline can't reject unheard.
        sent.catch(() => {});
        response = await Promise.race([sent, deadline]);
      } catch {
        return fail(controller.signal.aborted ? "timeout" : "unreachable");
      }
      if (response === "timeout") return fail("timeout");

      if (REDIRECTS.has(response.status)) {
        await discard(response);
        if (redirects >= CALENDAR_MAX_REDIRECTS) return fail("too_many_redirects");
        const location = response.headers.get("location");
        if (!location) return fail("redirect_refused");
        let next: URL;
        try {
          next = new URL(location, url);
        } catch {
          return fail("redirect_refused");
        }
        next.hash = "";
        const checked = checkCalendarUrl(next);
        if (!checked.ok) return fail("redirect_refused");
        url = checked.url;
        continue;
      }
      if (response.status === 304 && (etag || lastModified)) {
        await discard(response);
        return { status: "not_modified" };
      }
      if (response.status < 200 || response.status > 299) {
        await discard(response);
        return fail("http_status", response.status);
      }
      if (!CALENDAR_TYPES.has(mediaType(response.headers.get("content-type")))) {
        await discard(response);
        return fail("wrong_type");
      }
      const declared = response.headers.get("content-length");
      if (declared !== null && Number(declared) > maxBytes) {
        await discard(response);
        return fail("too_large");
      }
      const body = await readBody(response, maxBytes, deadline);
      if (body === "timeout") return fail("timeout");
      if (body === "too_large") return fail("too_large");
      if (body === "failed") return fail(controller.signal.aborted ? "timeout" : "unreachable");
      const text = new TextDecoder("utf-8").decode(body);
      if (!looksLikeCalendar(text)) return fail("not_calendar");
      return {
        status: "ok",
        text,
        etag: validator(response.headers.get("etag")),
        lastModified: validator(response.headers.get("last-modified")),
      };
    }
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/** Lets a response go without reading it. */
async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Already closed or errored: nothing to release.
  }
}

/**
 * The body's bytes, read a chunk at a time and abandoned as soon as they pass `maxBytes` or the
 * deadline passes.
 */
async function readBody(
  response: Response,
  maxBytes: number,
  deadline: Promise<"timeout">,
): Promise<Uint8Array | "timeout" | "too_large" | "failed"> {
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const read = reader.read();
      read.catch(() => {});
      const next = await Promise.race([read, deadline]);
      if (next === "timeout") {
        reader.cancel().catch(() => {});
        return "timeout";
      }
      if (next.done) break;
      const chunk: unknown = next.value;
      if (!(chunk instanceof Uint8Array)) {
        reader.cancel().catch(() => {});
        return "failed";
      }
      length += chunk.byteLength;
      if (length > maxBytes) {
        reader.cancel().catch(() => {});
        return "too_large";
      }
      chunks.push(chunk);
    }
  } catch {
    return "failed";
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
