// Email addresses and domains as calendars and CRMs give them, read with charCodeAt and no regular
// expressions (CodeQL's polynomial-ReDoS rule): a calendar's `mailto:` values, and the domains
// CRMs store for companies in whatever form someone typed them.
import { lowerAscii, startsWithAscii } from "./text";

/** RFC 5321's longest forward path, and its longest local part. */
const MAX_ADDRESS = 254;
const MAX_LOCAL = 64;
/** RFC 1035's longest name and label. */
const MAX_DOMAIN = 253;
const MAX_LABEL = 63;

function isLetter(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90);
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

/**
 * `value` as a DNS domain name in lower case, without a trailing dot, or null. Its labels hold
 * letters, digits, hyphens and underscores, 1 to 63 of them, never starting or ending with a
 * hyphen; it has at least two labels, and the last one starts with a letter, so no IPv4 address
 * reads as a domain. Internationalized names must arrive as punycode (`xn--`), as URL parsers and
 * mail headers give them.
 */
export function domainName(value: string): string | null {
  let name =
    value.length > 0 && value.charCodeAt(value.length - 1) === 46 ? value.slice(0, -1) : value;
  if (name.length === 0 || name.length > MAX_DOMAIN) return null;
  name = lowerAscii(name);
  let labels = 0;
  let start = 0;
  for (let i = 0; i <= name.length; i++) {
    const code = i < name.length ? name.charCodeAt(i) : 46;
    if (code === 46) {
      const length = i - start;
      if (length === 0 || length > MAX_LABEL) return null;
      if (name.charCodeAt(start) === 45 || name.charCodeAt(i - 1) === 45) return null;
      labels += 1;
      start = i + 1;
      continue;
    }
    if (!(isLetter(code) || isDigit(code) || code === 45 || code === 95)) return null;
  }
  if (labels < 2) return null;
  const last = name.lastIndexOf(".");
  return isLetter(name.charCodeAt(last + 1)) ? name : null;
}

/** Characters RFC 5322 allows unquoted in a local part (atext) and between its atoms. */
function isLocalChar(code: number): boolean {
  if (isLetter(code) || isDigit(code) || code === 46) return true;
  // ! # $ % & ' * + - / = ? ^ _ ` { | } ~
  return (
    code === 33 ||
    (code >= 35 && code <= 39) ||
    code === 42 ||
    code === 43 ||
    code === 45 ||
    code === 47 ||
    code === 61 ||
    code === 63 ||
    (code >= 94 && code <= 96) ||
    (code >= 123 && code <= 126) ||
    code > 0x7f
  );
}

/**
 * An address from a calendar (an attendee's or organizer's `mailto:` value, in any case) in lower
 * case, or null unless it reads as `local@domain`: a local part of at most 64 characters with no
 * spaces, quotes, or brackets, and a DNS domain (`domainName`). Rooms, resources, and `urn:`
 * values aren't addresses.
 */
export function calendarAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let text = value.trim();
  if (startsWithAscii(text, "mailto:")) text = text.slice(7).trim();
  if (text.length === 0 || text.length > MAX_ADDRESS) return null;
  const at = text.lastIndexOf("@");
  if (at <= 0 || at > MAX_LOCAL) return null;
  for (let i = 0; i < at; i++) {
    if (!isLocalChar(text.charCodeAt(i))) return null;
  }
  const domain = domainName(text.slice(at + 1));
  return domain ? `${lowerAscii(text.slice(0, at))}@${domain}` : null;
}

/** The domain of an address `calendarAddress` returned: everything after its last `@`. */
export function addressDomain(address: string): string {
  return address.slice(address.lastIndexOf("@") + 1);
}

/** Whether `domain` is `parent` or a subdomain of it. Both in lower case, as `domainName` gives. */
export function withinDomain(domain: string, parent: string): boolean {
  if (domain === parent) return true;
  return (
    domain.length > parent.length + 1 &&
    domain.endsWith(parent) &&
    domain.charCodeAt(domain.length - parent.length - 1) === 46
  );
}

/**
 * A company's domain as a CRM holds it, which people type in many forms ("Acme.com",
 * "https://www.acme.com/about", "acme.com:443", "www.acme.com."), reduced to its DNS name
 * ("acme.com"), or null when there's none. A leading `www.` goes; other subdomains stay.
 */
export function companyDomain(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let text = value.trim();
  if (text.length === 0 || text.length > 2 * MAX_DOMAIN) return null;
  // A scheme: letters, digits, + - . before "://".
  const scheme = text.indexOf("://");
  if (scheme > 0 && scheme <= 16) {
    let plain = true;
    for (let i = 0; i < scheme; i++) {
      const code = text.charCodeAt(i);
      if (!(isLetter(code) || isDigit(code) || code === 43 || code === 45 || code === 46)) {
        plain = false;
        break;
      }
    }
    if (plain) text = text.slice(scheme + 3);
  }
  // The authority ends at the first path, query, or fragment; the host follows any user info
  // (or a `mailto:` address's local part) and ends at a port.
  let end = text.length;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 47 || code === 63 || code === 35) {
      end = i;
      break;
    }
  }
  let host = text.slice(0, end);
  const at = host.lastIndexOf("@");
  if (at >= 0) host = host.slice(at + 1);
  const colon = host.indexOf(":");
  if (colon >= 0) host = host.slice(0, colon);
  if (startsWithAscii(host, "www.")) host = host.slice(4);
  return domainName(host);
}
