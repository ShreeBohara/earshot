// Dates and currency amounts, for the memory reader's value check (Phase 7 WP1; ADR 0057): the
// values an answer states, and the values in the words a citation quotes. Built on the value
// normalizers (`findDates`, `findAmounts`), which stay as the frozen rule-based reader uses them;
// the reading here adds what an account's history needs. Pure: no I/O, no clock.
//
// - **Dates in an answer** are calendar dates only: certain and not relative, so "90 days" or
//   "December" is no date. One that names no year compares by month and day alone.
// - **Dates in a quote** are read against the quoting turn's recorded time, in UTC, and must be
//   certain ("tomorrow" is; "next month" isn't). The normalizers read a yearless "January 22" as
//   the next one on or after the turn, for commitments; a history also says it of the past, so the
//   one a year earlier is a reading too. "This morning" said in the evening is the turn's own day,
//   where the normalizers' forward reading puts it on the next.
// - **Amounts** carry a currency as an ISO 4217 code. The normalizers name dollars, euros and
//   pounds; the words around an amount name the rest: a code before or after it ("CAD 6000"), a
//   symbol before it ("¥", "C$"), or currency words after it ("Canadian dollars", "yen"). In a quote,
//   those words may sit just outside the quoted span: the turn's own words count. An answer's amount
//   needs a currency; a quote's needn't ("the six thousand" holds a value), unless it's a lone
//   small number ("two"), which the normalizers mark bare, or a year ("2027").
import {
  type AmountExpression,
  type DateExpression,
  findAmounts,
  findDates,
} from "@earshot/understanding/normalize";

export interface DateValue {
  readonly kind: "date";
  /** `YYYY-MM-DD` readings. */
  readonly readings: readonly string[];
  /** The words name no year: an answer's is compared by month and day alone. */
  readonly yearless: boolean;
  /** `[start, end)` in the text it was read from (for a quote, the turn's text). */
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface AmountValue {
  readonly kind: "amount";
  /** One reading, or two for a range or alternatives. */
  readonly readings: readonly number[];
  /** ISO 4217, or null when the words name no currency. */
  readonly currency: string | null;
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export type MemoryValue = DateValue | AmountValue;
export type MemoryValueKind = MemoryValue["kind"];

/** A lookup with no inherited keys, so no word can name `constructor`. */
const entries = (table: Readonly<Record<string, string>>) => new Map(Object.entries(table));

/**
 * ISO 4217 codes read as a currency when written in capitals beside an amount: every national
 * currency in use, a few recently replaced, and the shared ones (XAF, XCD, XCG, XOF, XPF), but not
 * the fund, metal and testing codes. The whole list, so no currency's amount goes unchecked for
 * want of its code (an unread code would leave the number a count, which nothing checks).
 */
const CODES: ReadonlySet<string> = new Set([
  "AED",
  "AFN",
  "ALL",
  "AMD",
  "ANG",
  "AOA",
  "ARS",
  "AUD",
  "AWG",
  "AZN",
  "BAM",
  "BBD",
  "BDT",
  "BGN",
  "BHD",
  "BIF",
  "BMD",
  "BND",
  "BOB",
  "BRL",
  "BSD",
  "BTN",
  "BWP",
  "BYN",
  "BZD",
  "CAD",
  "CDF",
  "CHF",
  "CLP",
  "CNY",
  "COP",
  "CRC",
  "CUC",
  "CUP",
  "CVE",
  "CZK",
  "DJF",
  "DKK",
  "DOP",
  "DZD",
  "EGP",
  "ERN",
  "ETB",
  "EUR",
  "FJD",
  "FKP",
  "GBP",
  "GEL",
  "GHS",
  "GIP",
  "GMD",
  "GNF",
  "GTQ",
  "GYD",
  "HKD",
  "HNL",
  "HRK",
  "HTG",
  "HUF",
  "IDR",
  "ILS",
  "INR",
  "IQD",
  "IRR",
  "ISK",
  "JMD",
  "JOD",
  "JPY",
  "KES",
  "KGS",
  "KHR",
  "KMF",
  "KPW",
  "KRW",
  "KWD",
  "KYD",
  "KZT",
  "LAK",
  "LBP",
  "LKR",
  "LRD",
  "LSL",
  "LYD",
  "MAD",
  "MDL",
  "MGA",
  "MKD",
  "MMK",
  "MNT",
  "MOP",
  "MRU",
  "MUR",
  "MVR",
  "MWK",
  "MXN",
  "MYR",
  "MZN",
  "NAD",
  "NGN",
  "NIO",
  "NOK",
  "NPR",
  "NZD",
  "OMR",
  "PAB",
  "PEN",
  "PGK",
  "PHP",
  "PKR",
  "PLN",
  "PYG",
  "QAR",
  "RON",
  "RSD",
  "RUB",
  "RWF",
  "SAR",
  "SBD",
  "SCR",
  "SDG",
  "SEK",
  "SGD",
  "SHP",
  "SLE",
  "SLL",
  "SOS",
  "SRD",
  "SSP",
  "STN",
  "SVC",
  "SYP",
  "SZL",
  "THB",
  "TJS",
  "TMT",
  "TND",
  "TOP",
  "TRY",
  "TTD",
  "TWD",
  "TZS",
  "UAH",
  "UGX",
  "USD",
  "UYU",
  "UZS",
  "VED",
  "VES",
  "VND",
  "VUV",
  "WST",
  "XAF",
  "XCD",
  "XCG",
  "XOF",
  "XPF",
  "YER",
  "ZAR",
  "ZMW",
  "ZWG",
  "ZWL",
]);

/** Symbols written before an amount that the normalizers don't read. */
const SYMBOLS: ReadonlyMap<string, string> = entries({
  "¥": "JPY",
  "₹": "INR",
  "₩": "KRW",
  "₽": "RUB",
  "₺": "TRY",
  "₪": "ILS",
  "₱": "PHP",
  "₫": "VND",
  "₦": "NGN",
  "฿": "THB",
});

/** Letters written onto a dollar sign: "C$5,000", "A$", "NZ$". */
const DOLLAR_PREFIXES: ReadonlyMap<string, string> = entries({
  C: "CAD",
  CA: "CAD",
  CAN: "CAD",
  A: "AUD",
  AU: "AUD",
  NZ: "NZD",
  HK: "HKD",
  S: "SGD",
  SG: "SGD",
  US: "USD",
  R: "BRL",
  MX: "MXN",
  MEX: "MXN",
});

/** Currency words after an amount, one to three words, lowercased. */
const PHRASES: ReadonlyMap<string, string> = entries({
  dollar: "USD",
  dollars: "USD",
  buck: "USD",
  bucks: "USD",
  "us dollar": "USD",
  "us dollars": "USD",
  "american dollars": "USD",
  "canadian dollar": "CAD",
  "canadian dollars": "CAD",
  "australian dollar": "AUD",
  "australian dollars": "AUD",
  "new zealand dollar": "NZD",
  "new zealand dollars": "NZD",
  "hong kong dollar": "HKD",
  "hong kong dollars": "HKD",
  "singapore dollar": "SGD",
  "singapore dollars": "SGD",
  euro: "EUR",
  euros: "EUR",
  pound: "GBP",
  pounds: "GBP",
  "pound sterling": "GBP",
  "pounds sterling": "GBP",
  "british pounds": "GBP",
  sterling: "GBP",
  quid: "GBP",
  yen: "JPY",
  "japanese yen": "JPY",
  yuan: "CNY",
  "chinese yuan": "CNY",
  renminbi: "CNY",
  "swiss franc": "CHF",
  "swiss francs": "CHF",
  rupee: "INR",
  rupees: "INR",
  "indian rupees": "INR",
  "mexican peso": "MXN",
  "mexican pesos": "MXN",
  "brazilian real": "BRL",
  "brazilian reais": "BRL",
  reais: "BRL",
  rand: "ZAR",
  "south african rand": "ZAR",
  "korean won": "KRW",
  zloty: "PLN",
  zlotys: "PLN",
  "swedish kronor": "SEK",
  "swedish krona": "SEK",
  "norwegian kroner": "NOK",
  "norwegian krone": "NOK",
  "danish kroner": "DKK",
  "danish krone": "DKK",
});

/** "This morning" and the like: a part of the turn's own day. */
const SAME_DAY_PARTS = ["this morning", "this afternoon", "this evening", "tonight"];

const isUpper = (code: number) => code >= 65 && code <= 90;
const isDigit = (code: number) => code >= 48 && code <= 57;
const isLetter = (char: string) => char !== "" && /\p{L}/u.test(char);
const isSpace = (char: string) => char === " " || char === "\t" || char === "\n" || char === "\r";
const isJoiner = (char: string) => isSpace(char) || char === "-" || char === "‐" || char === "–";

/** Whether the text holds four digits in a row: a year. */
function hasYear(text: string): boolean {
  let run = 0;
  for (let i = 0; i < text.length; i++) {
    run = isDigit(text.charCodeAt(i)) ? run + 1 : 0;
    if (run === 4) return true;
  }
  return false;
}

/** Four digits from 1900 to 2199 with nothing else: a year, not an amount. */
function isYear(text: string): boolean {
  if (text.length !== 4) return false;
  for (let i = 0; i < 4; i++) if (!isDigit(text.charCodeAt(i))) return false;
  const year = Number(text);
  return year >= 1900 && year <= 2199;
}

/** The same month and day a year earlier, or null for February 29. */
function yearBefore(iso: string): string | null {
  const year = Number(iso.slice(0, 4));
  const rest = iso.slice(4);
  if (rest === "-02-29" || !Number.isInteger(year)) return null;
  return `${String(year - 1).padStart(4, "0")}${rest}`;
}

/** The dates in a text, read against `instant` in UTC; none for an unreadable instant. */
function datesIn(text: string, instant: string): DateExpression[] {
  try {
    return findDates(text, `${instant.slice(0, 19)}Z`, "UTC");
  } catch {
    return [];
  }
}

const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) =>
  a.start < b.end && b.start < a.end;

/** The capital letters just before `at`, with no space between: "C" of "C$". */
function lettersBefore(text: string, at: number): string {
  let start = at;
  while (start > 0 && isUpper(text.charCodeAt(start - 1))) start--;
  return start > 0 && isLetter(text.charAt(start - 1)) ? "" : text.slice(start, at);
}

/** A capitalized currency code just before `at`, spaces allowed between. */
function codeBefore(text: string, at: number): string | null {
  let end = at;
  while (end > 0 && isSpace(text.charAt(end - 1))) end--;
  const start = end - 3;
  if (start < 0 || (start > 0 && isLetter(text.charAt(start - 1)))) return null;
  const code = text.slice(start, end);
  return CODES.has(code) ? code : null;
}

/** A capitalized currency code just after `at`, spaces allowed between. */
function codeAfter(text: string, at: number): string | null {
  let start = at;
  while (start < text.length && isSpace(text.charAt(start))) start++;
  const end = start + 3;
  if (end > text.length || isLetter(text.charAt(end))) return null;
  const code = text.slice(start, end);
  return CODES.has(code) ? code : null;
}

/** A currency symbol just before `at`, spaces allowed between. */
function symbolBefore(text: string, at: number): string | null {
  let end = at;
  while (end > 0 && isSpace(text.charAt(end - 1))) end--;
  return SYMBOLS.get(text.charAt(end - 1)) ?? null;
}

/** Currency words just after `at`, across spaces and hyphens: "Canadian dollars", "-yen". */
function phraseAfter(text: string, at: number): string | null {
  const words: string[] = [];
  let index = at;
  while (words.length < 3) {
    while (index < text.length && isJoiner(text.charAt(index))) index++;
    const start = index;
    while (index < text.length && isLetter(text.charAt(index))) index++;
    if (index === start) break;
    words.push(text.slice(start, index).toLowerCase());
  }
  for (let count = words.length; count > 0; count--) {
    const code = PHRASES.get(words.slice(0, count).join(" "));
    if (code) return code;
  }
  return null;
}

/** The currency of the amount at `[start, end)` of `text`: its own, or the words around it. */
function currencyOf(text: string, amount: AmountExpression, start: number, end: number) {
  if (text.charAt(start) === "$") {
    const prefixed = DOLLAR_PREFIXES.get(lettersBefore(text, start));
    if (prefixed) return prefixed;
  }
  return (
    codeBefore(text, start) ??
    amount.currency ??
    symbolBefore(text, start) ??
    codeAfter(text, end) ??
    phraseAfter(text, end)
  );
}

const byStart = (a: MemoryValue, b: MemoryValue) => a.start - b.start || a.end - b.end;

/**
 * The dates and currency amounts an answer states, its dates read against the question's instant.
 * A number without a currency ("200", "3") is a count, not an amount.
 */
export function answerValues(answer: string, asOf: string): MemoryValue[] {
  const dates = datesIn(answer, asOf);
  const out: MemoryValue[] = [];
  for (const date of dates) {
    if (!date.certain || date.relative) continue;
    out.push({
      kind: "date",
      readings: date.readings,
      yearless: !hasYear(date.text),
      start: date.start,
      end: date.end,
      text: date.text,
    });
  }
  for (const amount of findAmounts(answer)) {
    if (dates.some((date) => overlaps(date, amount))) continue;
    const currency = currencyOf(answer, amount, amount.start, amount.end);
    if (currency === null) continue;
    out.push({
      kind: "amount",
      readings: amount.readings,
      currency,
      start: amount.start,
      end: amount.end,
      text: amount.text,
    });
  }
  return out.sort(byStart);
}

/**
 * The dates and amounts in the span `[start, end)` of a turn's text, its dates read against the
 * turn's recorded time (an ISO UTC timestamp). Offsets are the turn's.
 */
export function quoteValues(
  text: string,
  span: readonly [number, number],
  recordedAt: string,
): MemoryValue[] {
  const [from, to] = span;
  const quote = text.slice(from, to);
  const dates = datesIn(quote, recordedAt);
  const out: MemoryValue[] = [];
  for (const date of dates) {
    if (!date.certain) continue;
    const readings = new Set(date.readings);
    const yearless = !hasYear(date.text);
    if (!date.relative && yearless) {
      for (const reading of date.readings) {
        const earlier = yearBefore(reading);
        if (earlier) readings.add(earlier);
      }
    }
    const lower = date.text.toLowerCase();
    if (date.relative && SAME_DAY_PARTS.some((part) => lower.includes(part))) {
      readings.add(recordedAt.slice(0, 10));
    }
    out.push({
      kind: "date",
      readings: [...readings],
      yearless,
      start: from + date.start,
      end: from + date.end,
      text: date.text,
    });
  }
  for (const amount of findAmounts(quote)) {
    if (dates.some((date) => overlaps(date, amount))) continue;
    const start = from + amount.start;
    const end = from + amount.end;
    const currency = currencyOf(text, amount, start, end);
    if (currency === null && (amount.bare || isYear(amount.text))) continue;
    out.push({
      kind: "amount",
      readings: amount.readings,
      currency,
      start,
      end,
      text: amount.text,
    });
  }
  return out.sort(byStart);
}

/**
 * Whether a quote's value says the answer's: a date with a reading in common (by month and day
 * when the answer names no year); an amount with a reading in common, in the same currency when
 * the quote names one.
 */
export function sameValue(answer: MemoryValue, quote: MemoryValue): boolean {
  if (answer.kind === "date" && quote.kind === "date") {
    const key = (reading: string) => (answer.yearless ? reading.slice(5) : reading);
    const wanted = new Set(answer.readings.map(key));
    return quote.readings.some((reading) => wanted.has(key(reading)));
  }
  if (answer.kind === "amount" && quote.kind === "amount") {
    if (answer.currency !== null && quote.currency !== null && answer.currency !== quote.currency) {
      return false;
    }
    return answer.readings.some((a) => quote.readings.some((q) => Math.abs(a - q) < 1e-6));
  }
  return false;
}

/**
 * Whether a quote's value could go into computing the answer's: the same kind, and for an amount
 * a currency that doesn't conflict (the same, or none named).
 */
export function comparable(answer: MemoryValue, quote: MemoryValue): boolean {
  if (answer.kind !== quote.kind) return false;
  if (answer.kind === "amount" && quote.kind === "amount") {
    return (
      answer.currency === null || quote.currency === null || answer.currency === quote.currency
    );
  }
  return true;
}

/** A value's identity, for counting distinct values: its kind, readings and currency. */
export function valueKey(value: MemoryValue): string {
  return value.kind === "date"
    ? `date:${[...value.readings].sort().join("|")}`
    : `amount:${value.readings.join("|")}:${value.currency ?? ""}`;
}
