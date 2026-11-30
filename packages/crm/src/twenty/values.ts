// Values between Earshot's forms and Twenty's (docs/adr/0042), as Twenty v2.63.0 takes and answers
// them: an amount in micros, a close date in a date-time field, a phone in parts, a person's name
// in two, and the record ids `client_id` mode chooses. Pure.
import type { FieldValue } from "@earshot/core";
import { markerUuid } from "../markers";
import { ACTIVITY_LINE_PREFIX } from "../plan/line";

/** What Twenty calls US dollars, the currency Earshot's amounts are in. */
export const TWENTY_CURRENCY = "USD";

/** The longest note title the adapter writes; the body holds the whole text. */
export const TWENTY_TITLE_CHARS = 100;

/**
 * The record id `client_id` mode gives a write: `markerUuid`'s bits in a version-4 layout, with the
 * link's index (0 to 15) in its last hex digit for a write that makes more than one record. Twenty
 * v2.63.0 refuses UUID versions 6 to 8 as ids (`INVALID_QUERY_INPUT`), so `markerUuid`'s version 8
 * can't be sent as it is; the marker's 100 bits stay, and a retry gets the same id.
 */
export function twentyRecordId(marker: string, link = 0): string {
  if (!Number.isInteger(link) || link < 0 || link > 15) {
    throw new RangeError("a write links at most 16 records");
  }
  const uuid = markerUuid(marker);
  return `${uuid.slice(0, 14)}4${uuid.slice(15, 35)}${link.toString(16)}`;
}

/** An amount in US dollars as Twenty's currency field takes it. */
export function twentyAmount(amount: number): { amountMicros: number; currencyCode: string } {
  return { amountMicros: Math.round(amount * 1_000_000), currencyCode: TWENTY_CURRENCY };
}

/** Whether an existing amount has a currency Earshot cannot safely replace. */
export function hasUnsupportedCurrency(value: unknown): boolean {
  const amount = value as { amountMicros?: unknown; currencyCode?: unknown } | null;
  const currency = amount?.currencyCode;
  return currency !== TWENTY_CURRENCY && (currency != null || amount?.amountMicros != null);
}

/** A currency field's amount in dollars, as the mirror holds it; null when it holds none. */
export function amountOf(value: unknown): number | null {
  if (hasUnsupportedCurrency(value)) return null;
  const micros = (value as { amountMicros?: unknown } | null)?.amountMicros;
  if (typeof micros === "number" && Number.isFinite(micros)) return micros / 1_000_000;
  if (typeof micros === "string" && /^-?\d+$/.test(micros)) return Number(micros) / 1_000_000;
  return null;
}

/**
 * A close date (`YYYY-MM-DD`) as Twenty's date-time `closeDate` takes it: noon UTC, so the day
 * reads the same in every time zone from UTC−11 to UTC+11, and the date part reads it back.
 */
export function twentyCloseDate(day: string): string {
  return `${day}T12:00:00.000Z`;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;

/** A date-time field's day (its date part, in UTC), as the mirror holds a close date; null for none. */
export function dayOf(value: unknown): string | null {
  return typeof value === "string" && ISO_DAY.test(value) ? value.slice(0, 10) : null;
}

/** Text as the mirror holds it: null for none or empty, as Twenty answers an unset text field. */
export function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * A phones field's primary number as one string, as the mirror holds it: E.164 (`+13125550177`),
 * since Twenty answers a number it took as its calling code and its national digits apart.
 */
export function phoneOf(value: unknown): string | null {
  const phones = value as {
    primaryPhoneNumber?: unknown;
    primaryPhoneCallingCode?: unknown;
  } | null;
  const number = textOrNull(phones?.primaryPhoneNumber);
  if (number === null) return null;
  if (number.startsWith("+")) return number;
  const code = textOrNull(phones?.primaryPhoneCallingCode);
  return code === null ? number : `${code.startsWith("+") ? code : `+${code}`}${number}`;
}

/** An emails field's primary address; null for none. */
export function emailOf(value: unknown): string | null {
  return textOrNull((value as { primaryEmail?: unknown } | null)?.primaryEmail);
}

/** A person's full name from Twenty's two parts; null for none. */
export function personNameOf(value: unknown): string | null {
  const name = value as { firstName?: unknown; lastName?: unknown } | null;
  const parts = [name?.firstName, name?.lastName].filter(
    (part): part is string => typeof part === "string" && part.trim() !== "",
  );
  return parts.length === 0 ? null : parts.join(" ");
}

/**
 * A note's title, from its text: the first line that isn't the activity line, cut to 100
 * characters with "…" (Twenty lists notes by title; the body holds everything).
 */
export function noteTitle(body: string): string {
  const line =
    body
      .split("\n")
      .map((text) => text.trim())
      .find((text) => text !== "" && !text.startsWith(ACTIVITY_LINE_PREFIX)) ?? "From your debrief";
  return line.length <= TWENTY_TITLE_CHARS
    ? line
    : `${line.slice(0, TWENTY_TITLE_CHARS - 1).trimEnd()}…`;
}

/** A scalar as a field value; anything else is none. */
export function scalarOf(value: unknown): FieldValue {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? value
    : null;
}
