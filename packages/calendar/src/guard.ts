// The SSRF guards on a private calendar address (Phase 7 WP5a, docs/adr/0060). Earshot's server
// fetches an address a user pasted, so the address must not point it at anything but a public
// calendar host: https only, on port 443, with no user info, at a DNS name that isn't an IP
// address in any spelling or a local or internal name. The same rules check every redirect
// (./fetch.ts). Pure: no I/O, no DNS, so every rule has a test. A name of this form can still
// resolve to a private address, or be re-pointed to one: the fetch that connects answers for
// that (workerd's in a Worker, ../node/fetch.ts under Node, docs/adr/0060).
import { domainName } from "./email";
import { lowerAscii, startsWithAscii } from "./text";

/** The longest address Earshot reads. Calendar providers' secret addresses are under 300. */
export const MAX_CALENDAR_ADDRESS = 2048;

/** Why an address was refused. Fixed codes: an address is never quoted back. */
export type AddressRefusal =
  /** Not a URL, or longer than `MAX_CALENDAR_ADDRESS`, or with spaces or controls in it. */
  | "malformed"
  /** A scheme other than https: (webcal:, as calendars hand it out, is read as https:). */
  | "scheme"
  /** A port other than 443. */
  | "port"
  /** A user name or password in the URL. */
  | "credentials"
  /** An IP address: dotted, decimal, octal, or hex IPv4, or IPv6 in brackets (IPv4-mapped too). */
  | "ip_address"
  /** localhost, *.localhost, *.local, *.internal, home.arpa and other .arpa names. */
  | "local_name"
  /** A host with no dot, which only a local resolver could answer. */
  | "single_label"
  /** A host that isn't a DNS name. */
  | "invalid_host";

export type AddressCheck =
  | { readonly ok: true; readonly url: URL }
  | { readonly ok: false; readonly reason: AddressRefusal };

/** Names that only a local network answers (RFC 6761, RFC 6762, RFC 8375, ICANN's .internal). */
const LOCAL_SUFFIXES = ["localhost", "local", "internal", "arpa"] as const;

function refuse(reason: AddressRefusal): AddressCheck {
  return { ok: false, reason };
}

/** A label the URL standard reads as a number: decimal digits, or `0x` and hex digits. */
function isNumericLabel(label: string): boolean {
  if (label.length === 0) return false;
  let i = 0;
  const hex =
    label.length >= 2 &&
    label.charCodeAt(0) === 48 &&
    (label.charCodeAt(1) === 120 || label.charCodeAt(1) === 88);
  if (hex) i = 2;
  for (; i < label.length; i++) {
    const code = label.charCodeAt(i);
    const digit = code >= 48 && code <= 57;
    const letter = (code >= 97 && code <= 102) || (code >= 65 && code <= 70);
    if (!(digit || (hex && letter))) return false;
  }
  return true;
}

/**
 * Checks a URL Earshot is about to fetch, a user's address or a redirect's `Location` already
 * resolved against the request's URL. The URL parser has normalized the host already: IPv4 in
 * decimal (`2130706433`), octal (`0177.0.0.1`) or hex (`0x7f.1`) reads as `127.0.0.1`, and
 * IPv6, IPv4-mapped included, keeps its brackets.
 */
export function checkCalendarUrl(url: URL): AddressCheck {
  if (url.protocol !== "https:") return refuse("scheme");
  // The parser drops the default port, so any port left isn't 443.
  if (url.port !== "") return refuse("port");
  if (url.username !== "" || url.password !== "") return refuse("credentials");
  const host = url.hostname;
  if (host.startsWith("[") || host.includes(":")) return refuse("ip_address");
  const bare = host.endsWith(".") ? host.slice(0, -1) : host;
  if (bare.length === 0) return refuse("invalid_host");
  // A host whose last label is a number is an IPv4 address to the URL standard, whatever the
  // parser left of it (a backstop: the WHATWG parser has already rewritten it as dotted decimal).
  if (isNumericLabel(bare.slice(bare.lastIndexOf(".") + 1))) return refuse("ip_address");
  const lower = lowerAscii(bare);
  for (const suffix of LOCAL_SUFFIXES) {
    if (lower === suffix || lower.endsWith(`.${suffix}`)) return refuse("local_name");
  }
  if (!lower.includes(".")) return refuse("single_label");
  return domainName(lower) ? { ok: true, url } : refuse("invalid_host");
}

/**
 * Reads an address a user pasted. `webcal://`, which Apple and others hand out for a subscribed
 * calendar, means the same address over https. Spaces and control characters inside the address
 * are refused rather than dropped, since the URL parser would silently remove some of them.
 * Returns the URL to fetch, without its fragment, or why it was refused.
 */
export function parseCalendarAddress(input: string): AddressCheck {
  const text = input.trim();
  if (text.length === 0 || text.length > MAX_CALENDAR_ADDRESS) return refuse("malformed");
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f || code === 0x5c) return refuse("malformed");
  }
  const https = startsWithAscii(text, "webcal://") ? `https://${text.slice(9)}` : text;
  let url: URL;
  try {
    url = new URL(https);
  } catch {
    return refuse("malformed");
  }
  url.hash = "";
  return checkCalendarUrl(url);
}

/**
 * What Earshot shows for a stored address instead of the address: the host and the last four
 * characters of the path (`calendar.google.com/…/.ics`). The rest of the path, and the query, are
 * where providers put the secret.
 */
export function calendarHint(url: URL): string {
  const tail = url.pathname.slice(1).slice(-4);
  return tail === "" ? url.hostname : `${url.hostname}/…${tail}`;
}
