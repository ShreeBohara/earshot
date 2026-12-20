import { describe, expect, it } from "vitest";
import { eventRule, ruleText, zoneRule } from "../src/rrule";

const written = (value: string) => {
  const rule = eventRule(value);
  return rule === null ? null : ruleText(rule);
};

describe("eventRule", () => {
  it("reads the rules Google, Outlook and iCloud write, and writes them back plainly", () => {
    expect(written("FREQ=WEEKLY;BYDAY=MO,WE,FR")).toBe("FREQ=WEEKLY;BYDAY=MO,WE,FR");
    expect(written("FREQ=WEEKLY;WKST=SU;INTERVAL=2;BYDAY=TU")).toBe(
      "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;WKST=SU",
    );
    expect(written("FREQ=DAILY;COUNT=10")).toBe("FREQ=DAILY;COUNT=10");
    expect(written("FREQ=DAILY;UNTIL=20261231T235959Z")).toBe("FREQ=DAILY;UNTIL=20261231T235959Z");
    expect(written("FREQ=MONTHLY;BYDAY=-1FR")).toBe("FREQ=MONTHLY;BYDAY=-1FR");
    expect(written("FREQ=MONTHLY;BYMONTHDAY=15")).toBe("FREQ=MONTHLY;BYMONTHDAY=15");
    expect(written("FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1")).toBe(
      "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1",
    );
    expect(written("FREQ=YEARLY;BYMONTH=3;BYDAY=2SU")).toBe("FREQ=YEARLY;BYDAY=2SU;BYMONTH=3");
    expect(written("freq=weekly;byday=mo")).toBe("FREQ=WEEKLY;BYDAY=MO");
  });

  it("refuses rules more frequent than daily, however they're written", () => {
    for (const freq of ["SECONDLY", "MINUTELY", "HOURLY", "secondly"]) {
      expect(eventRule(`FREQ=${freq}`)).toBeNull();
      expect(eventRule(`FREQ=${freq};COUNT=5`)).toBeNull();
    }
  });

  it("refuses parts calendars don't write: times of day, week numbers, days of the year", () => {
    for (const value of [
      "FREQ=DAILY;BYHOUR=9,10",
      "FREQ=DAILY;BYMINUTE=0",
      "FREQ=DAILY;BYSECOND=0",
      "FREQ=YEARLY;BYWEEKNO=20",
      "FREQ=YEARLY;BYYEARDAY=100",
      "FREQ=DAILY;X-NAME=1",
    ]) {
      expect(eventRule(value)).toBeNull();
    }
  });

  it("refuses a rule that names a part twice, or COUNT with UNTIL", () => {
    expect(eventRule("FREQ=DAILY;FREQ=WEEKLY")).toBeNull();
    expect(eventRule("FREQ=WEEKLY;BYDAY=MO;BYDAY=TU")).toBeNull();
    expect(eventRule("FREQ=WEEKLY;BYDAY=MO,MO")).toBeNull();
    expect(eventRule("FREQ=DAILY;COUNT=5;UNTIL=20261231T235959Z")).toBeNull();
  });

  it("refuses values out of range", () => {
    for (const value of [
      "FREQ=DAILY;INTERVAL=0",
      "FREQ=DAILY;INTERVAL=1001",
      "FREQ=DAILY;INTERVAL=-1",
      "FREQ=DAILY;COUNT=0",
      "FREQ=DAILY;COUNT=1000001",
      "FREQ=DAILY;UNTIL=20261332T000000Z",
      "FREQ=MONTHLY;BYMONTHDAY=0",
      "FREQ=MONTHLY;BYMONTHDAY=32",
      "FREQ=MONTHLY;BYDAY=6MO",
      "FREQ=YEARLY;BYDAY=54MO",
      "FREQ=YEARLY;BYMONTH=13",
      "FREQ=MONTHLY;BYDAY=MO;BYSETPOS=0",
      "FREQ=WEEKLY;BYDAY=XX",
      "FREQ=WEEKLY;WKST=XX",
    ]) {
      expect(eventRule(value), value).toBeNull();
    }
  });

  it("refuses an ordinal weekday or a day of the month in a daily or weekly rule", () => {
    expect(eventRule("FREQ=WEEKLY;BYDAY=1MO")).toBeNull();
    expect(eventRule("FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30")).toBeNull();
    expect(eventRule("FREQ=WEEKLY;BYMONTHDAY=1")).toBeNull();
    expect(eventRule("FREQ=MONTHLY;BYSETPOS=1")).toBeNull();
  });

  it("refuses lists longer than a calendar writes, and text longer than any rule", () => {
    expect(eventRule("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA,SU")).not.toBeNull();
    expect(eventRule("FREQ=MONTHLY;BYDAY=1MO,2MO,3MO,4MO,5MO,-1MO,-2MO,-3MO")).toBeNull();
    expect(eventRule("FREQ=MONTHLY;BYDAY=MO;BYSETPOS=1,2,3,4,5,-1,-2,-3")).toBeNull();
    expect(eventRule(`FREQ=DAILY;${"COUNT=1;".repeat(80)}`)).toBeNull();
    expect(eventRule("")).toBeNull();
  });
});

describe("zoneRule", () => {
  it("reads a yearly change on the nth weekday, a day of the month, or a weekday among days", () => {
    expect(zoneRule("FREQ=YEARLY;BYMONTH=3;BYDAY=2SU")).not.toBeNull();
    expect(zoneRule("FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10")).not.toBeNull();
    expect(zoneRule("FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=21")).not.toBeNull();
    expect(zoneRule("FREQ=YEARLY;BYMONTH=4;BYDAY=SU;BYMONTHDAY=8,9,10,11,12,13,14")).not.toBeNull();
    expect(zoneRule("FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU;UNTIL=20061029T060000Z")).not.toBeNull();
    expect(zoneRule("FREQ=YEARLY")).not.toBeNull();
  });

  it("refuses any rule that changes the offset more than once a year", () => {
    for (const value of [
      "FREQ=MINUTELY",
      "FREQ=SECONDLY;BYMONTH=3",
      "FREQ=HOURLY",
      "FREQ=DAILY",
      "FREQ=WEEKLY;BYDAY=SU",
      "FREQ=MONTHLY;BYDAY=1SU",
      "FREQ=YEARLY;INTERVAL=2;BYMONTH=3;BYDAY=2SU",
      "FREQ=YEARLY;BYMONTH=3,10;BYDAY=2SU",
      "FREQ=YEARLY;BYMONTH=3;BYDAY=SU",
      "FREQ=YEARLY;BYMONTH=3;BYDAY=2SU,3SU",
      "FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=1,2",
      "FREQ=YEARLY;BYDAY=2SU",
      "FREQ=YEARLY;BYMONTH=3;BYDAY=2SU;BYSETPOS=1",
      "FREQ=YEARLY;BYMONTH=3;BYDAY=2SU;COUNT=1001",
    ]) {
      expect(zoneRule(value), value).toBeNull();
    }
  });
});
