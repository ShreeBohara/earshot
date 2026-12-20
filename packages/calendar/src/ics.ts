// Reading ICS text line by line (RFC 5545 §3.1), with charCodeAt and no regular expressions:
// unfolding, and splitting a content line into its name, parameters, and value.
import { startsWithAscii, upperAscii } from "./text";

/** Whether a text begins with a calendar, past a byte-order mark and white space. */
export function looksLikeCalendar(text: string): boolean {
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code === 0xfeff || code === 0x20 || code === 0x09 || code === 0x0d || code === 0x0a) i++;
    else break;
  }
  return startsWithAscii(text, "BEGIN:VCALENDAR", i);
}

/** A content line: its name in upper case, its raw parameter text, and its value. */
export interface ContentLine {
  readonly name: string;
  readonly params: string;
  readonly value: string;
}

/**
 * The text's logical lines: physical lines joined where a line break is followed by a space or
 * a tab (folding), with the break and that one character removed. CRLF, LF, and CR all end a
 * line, since files in the wild use each.
 */
export function unfoldLines(text: string): string[] {
  const lines: string[] = [];
  let pending = "";
  let start = 0;
  const length = text.length;
  let i = 0;
  while (i < length) {
    const code = text.charCodeAt(i);
    if (code !== 13 && code !== 10) {
      i++;
      continue;
    }
    const segment = text.slice(start, i);
    let next = i + 1;
    if (code === 13 && next < length && text.charCodeAt(next) === 10) next++;
    const following = next < length ? text.charCodeAt(next) : -1;
    if (following === 32 || following === 9) {
      pending += segment;
      start = next + 1;
      i = next + 1;
      continue;
    }
    lines.push(pending + segment);
    pending = "";
    start = next;
    i = next;
  }
  const rest = pending + text.slice(start);
  if (rest.length > 0) lines.push(rest);
  return lines;
}

/** Splits a content line at its first colon outside quotes; null when it has none. */
export function splitLine(line: string): ContentLine | null {
  let quoted = false;
  let semicolon = -1;
  for (let i = 0; i < line.length; i++) {
    const code = line.charCodeAt(i);
    if (code === 34) {
      quoted = !quoted;
    } else if (!quoted) {
      if (code === 59 && semicolon < 0) {
        semicolon = i;
      } else if (code === 58) {
        const end = semicolon < 0 ? i : semicolon;
        return {
          name: upperAscii(line.slice(0, end)),
          params: semicolon < 0 ? "" : line.slice(semicolon + 1, i),
          value: line.slice(i + 1),
        };
      }
    }
  }
  return null;
}

/**
 * A parameter's value from a line's parameter text (`TZID=America/Chicago;VALUE=DATE`), its
 * quotes removed, or null. The name is matched in any case.
 */
export function paramValue(params: string, name: string): string | null {
  const wanted = upperAscii(name);
  let quoted = false;
  let start = 0;
  for (let i = 0; i <= params.length; i++) {
    const code = i < params.length ? params.charCodeAt(i) : 59;
    if (code === 34) quoted = !quoted;
    if (code !== 59 || quoted) continue;
    const part = params.slice(start, i);
    start = i + 1;
    const equals = part.indexOf("=");
    if (equals < 0 || upperAscii(part.slice(0, equals)) !== wanted) continue;
    let value = part.slice(equals + 1);
    if (
      value.length >= 2 &&
      value.charCodeAt(0) === 34 &&
      value.charCodeAt(value.length - 1) === 34
    ) {
      value = value.slice(1, -1);
    }
    return value;
  }
  return null;
}

/** The `KEY=VALUE` parts of a recurrence rule, keys in upper case. */
export function ruleParts(rule: string): Map<string, string> {
  const parts = new Map<string, string>();
  let start = 0;
  for (let i = 0; i <= rule.length; i++) {
    if (i < rule.length && rule.charCodeAt(i) !== 59) continue;
    const part = rule.slice(start, i);
    start = i + 1;
    const equals = part.indexOf("=");
    if (equals > 0)
      parts.set(upperAscii(part.slice(0, equals).trim()), part.slice(equals + 1).trim());
  }
  return parts;
}

/** The `YYYYMMDD` a DATE or DATE-TIME value starts with, or null if it doesn't start with one. */
export function dateOf(value: string): string | null {
  const text = value.trim();
  if (text.length < 8) return null;
  for (let i = 0; i < 8; i++) {
    const code = text.charCodeAt(i);
    if (code < 48 || code > 57) return null;
  }
  return text.slice(0, 8);
}

/** A UTC instant's date as `YYYYMMDD`. */
export function utcDate(ms: number): string {
  const date = new Date(ms);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}
