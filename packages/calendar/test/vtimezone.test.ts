import { describe, expect, it } from "vitest";
import { calendarWindow } from "../src/parse";
import {
  MAX_ZONE_SOURCE_BYTES,
  MAX_ZONES,
  MAX_ZONES_SOURCE_BYTES,
  prefilterCalendar,
} from "../src/prefilter";
import { MAX_ZONE_PARTS, MAX_ZONE_RDATES, sanitizeZone } from "../src/vtimezone";
import { calendar, NEW_YORK, OUTLOOK_EASTERN } from "./ics";

function zone(parts: readonly (readonly string[])[], tzid = "Test/Zone"): string[] {
  return ["BEGIN:VTIMEZONE", `TZID:${tzid}`, ...parts.flat(), "END:VTIMEZONE"];
}

function part(
  kind: "STANDARD" | "DAYLIGHT",
  start: string,
  from: string,
  to: string,
  extra: readonly string[] = [],
): string[] {
  return [
    `BEGIN:${kind}`,
    `DTSTART:${start}`,
    `TZOFFSETFROM:${from}`,
    `TZOFFSETTO:${to}`,
    ...extra,
    `END:${kind}`,
  ];
}

/** The rebuilt zone's lines, or null. */
function rebuilt(lines: readonly string[], cutoffYear = 2025): string[] | null {
  const result = sanitizeZone(lines, cutoffYear);
  return result === null ? null : result.text.trimEnd().split("\r\n");
}

const partCount = (lines: readonly string[]) =>
  lines.filter((line) => line === "BEGIN:STANDARD" || line === "BEGIN:DAYLIGHT").length;

describe("sanitizeZone", () => {
  it("rebuilds Google's New York from the cutoff year, without the lines it doesn't need", () => {
    expect(rebuilt(NEW_YORK)).toEqual([
      "BEGIN:VTIMEZONE",
      "TZID:America/New_York",
      "BEGIN:DAYLIGHT",
      "DTSTART:20250308T020000",
      "TZOFFSETFROM:-0500",
      "TZOFFSETTO:-0400",
      "RRULE:FREQ=YEARLY;BYDAY=2SU;BYMONTH=3",
      "END:DAYLIGHT",
      "BEGIN:STANDARD",
      "DTSTART:20251101T020000",
      "TZOFFSETFROM:-0400",
      "TZOFFSETTO:-0500",
      "RRULE:FREQ=YEARLY;BYDAY=1SU;BYMONTH=11",
      "END:STANDARD",
      "END:VTIMEZONE",
    ]);
  });

  it("moves Outlook's rules from 1601 to the cutoff year", () => {
    const lines = rebuilt(OUTLOOK_EASTERN) ?? [];
    expect(lines).toContain("DTSTART:20250101T020000");
    expect(lines.join("\n")).not.toContain("1601");
    expect(partCount(lines)).toBe(2);
  });

  it("drops a part ruled more often than once a year, and keeps the others", () => {
    const lines = rebuilt(
      zone([
        part("STANDARD", "19700101T000000", "+0100", "+0000", ["RRULE:FREQ=MINUTELY"]),
        part("STANDARD", "19700101T000000", "+0100", "+0000", ["RRULE:FREQ=DAILY;BYHOUR=1"]),
        part("STANDARD", "19700101T000000", "+0100", "+0000", ["RRULE:FREQ=YEARLY;INTERVAL=2"]),
        part("DAYLIGHT", "19700329T020000", "+0000", "+0100", [
          "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
        ]),
      ]),
    );
    expect(lines?.join("\n")).not.toMatch(/MINUTELY|DAILY|INTERVAL/);
    expect(partCount(lines ?? [])).toBe(1);
  });

  it("starts a rule that ends far ahead, or after a count, at the cutoff year too", () => {
    const lines = rebuilt(
      zone([
        part("DAYLIGHT", "16010325T020000", "+0000", "+0100", [
          "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU;UNTIL=99991231T000000Z",
        ]),
        part("STANDARD", "16011028T030000", "+0100", "+0000", [
          "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU;COUNT=999",
        ]),
      ]),
    );
    expect(lines).toContain("DTSTART:20250325T020000");
    expect(lines).toContain("RRULE:FREQ=YEARLY;UNTIL=99991231T000000Z;BYDAY=-1SU;BYMONTH=3");
    expect(lines).toContain("DTSTART:20251028T030000");
    // COUNT=999 from 1601 ends in 2599: an UNTIL from the cutoff year, so no years are walked.
    expect(lines).toContain("RRULE:FREQ=YEARLY;UNTIL=25991231T235959Z;BYDAY=-1SU;BYMONTH=10");
  });

  it("keeps a part that ended before the cutoff as one change, the latest of them", () => {
    const lines = rebuilt(
      zone([
        part("DAYLIGHT", "19670430T020000", "-0500", "-0400", [
          "RRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=-1SU;UNTIL=19730429T070000Z",
        ]),
        part("STANDARD", "19671029T020000", "-0400", "-0500", [
          "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU;UNTIL=20061029T060000Z",
        ]),
        part("DAYLIGHT", "20070311T020000", "-0500", "-0400", [
          "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
        ]),
        part("STANDARD", "20071104T020000", "-0400", "-0500", [
          "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
        ]),
      ]),
    );
    expect(partCount(lines ?? [])).toBe(3);
    // The standard part that ran until 2006, as the one change at its start: the offset before.
    expect(lines?.slice(2, 7)).toEqual([
      "BEGIN:STANDARD",
      "DTSTART:19671029T020000",
      "TZOFFSETFROM:-0400",
      "TZOFFSETTO:-0500",
      "END:STANDARD",
    ]);
  });

  it("keeps at most eight RDATEs, in the years around the window, in order", () => {
    const dates: string[] = [];
    for (let year = 2010; year <= 2040; year++) {
      dates.push(`${year}0315T020000`, `${year}0615T020000`, `${year}1015T020000`);
    }
    const lines = rebuilt(
      zone([
        part("DAYLIGHT", "20100315T020000", "+0000", "+0100", [
          `RDATE:${dates.reverse().join(",")}`,
        ]),
      ]),
    );
    const rdate = lines?.find((line) => line.startsWith("RDATE:")) ?? "";
    const kept = rdate.slice("RDATE:".length).split(",");
    expect(kept).toHaveLength(MAX_ZONE_RDATES);
    expect(kept[0]).toBe("20250315T020000");
    expect([...kept].sort()).toEqual(kept);
    for (const date of kept) expect(date >= "2025" && date < "2029").toBe(true);
  });

  it("keeps at most six parts", () => {
    const parts: string[][] = [];
    for (let i = 0; i < 40; i++) {
      parts.push(
        part(i % 2 === 0 ? "DAYLIGHT" : "STANDARD", `${1700 + i}0101T020000`, "+0000", "+0100", [
          `RRULE:FREQ=YEARLY;BYMONTH=${1 + (i % 12)};BYDAY=1SU`,
        ]),
      );
    }
    expect(partCount(rebuilt(zone(parts)) ?? [])).toBe(MAX_ZONE_PARTS);
  });

  it("leaves out a part with a line it can't read, and refuses a zone it can't use", () => {
    const good = part("STANDARD", "19700101T000000", "+0100", "+0100");
    expect(rebuilt(zone([good, part("DAYLIGHT", "19700101", "+0100", "+0200")]))).toHaveLength(8);
    expect(rebuilt(zone([part("STANDARD", "19700101T000000", "+01", "+0100")]))).toBeNull();
    expect(
      rebuilt(zone([part("STANDARD", "20250101T000000", "+0100", "+0100", ["RDATE:20250601"])])),
    ).toBeNull();
    expect(rebuilt(zone([good], ""))).toBeNull();
    expect(rebuilt(["BEGIN:VTIMEZONE", ...good, "END:VTIMEZONE"])).toBeNull();
  });
});

describe("prefilterCalendar: time zones", () => {
  const NOW = new Date("2026-03-02T12:00:00Z");
  const window = calendarWindow(NOW);
  const prefilter = (text: string) => {
    const result = prefilterCalendar(text, {
      from: window.from.getTime(),
      to: window.to.getTime(),
    });
    if (result === null) throw new Error("not a calendar");
    return result;
  };

  /** A zone of one part and filler lines, their text (line breaks aside) about `bytes` long. */
  function bulky(tzid: string, bytes: number): string[] {
    const lines = zone([part("STANDARD", "19700101T000000", "+0100", "+0100")], tzid);
    const filler: string[] = [];
    let size = lines.join("").length;
    for (let i = 0; size < bytes; i++) {
      const line = `X-FILLER-${i}:${"x".repeat(100)}`;
      filler.push(line);
      size += line.length;
    }
    return [...lines.slice(0, 2), ...filler, ...lines.slice(2)];
  }

  it("skips a zone longer than it rebuilds", () => {
    const result = prefilter(
      calendar([], [...bulky("Long/Zone", MAX_ZONE_SOURCE_BYTES + 200), ...NEW_YORK]),
    );
    expect(result.zones.map((kept) => kept.tzid)).toEqual(["America/New_York"]);
  });

  it(`keeps at most ${MAX_ZONES} zones`, () => {
    const zones: string[] = [];
    for (let i = 0; i < MAX_ZONES + 5; i++) {
      zones.push(...zone([part("STANDARD", "19700101T000000", "+0100", "+0100")], `Zone/${i}`));
    }
    expect(prefilter(calendar([], zones)).zones).toHaveLength(MAX_ZONES);
  });

  it(`stops rebuilding zones once ${MAX_ZONES_SOURCE_BYTES / 1024} KiB of them are read`, () => {
    const zones: string[] = [];
    for (let i = 0; i < 8; i++) zones.push(...bulky(`Big/${i}`, MAX_ZONE_SOURCE_BYTES - 512));
    const kept = prefilter(calendar([], zones)).zones;
    expect(kept.length).toBe(Math.ceil(MAX_ZONES_SOURCE_BYTES / (MAX_ZONE_SOURCE_BYTES - 512)));
  });
});
