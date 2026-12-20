import ICAL from "ical.js";
import { describe, expect, it } from "vitest";
import {
  chargeText,
  chargeWork,
  lastWorkSpent,
  originalIsDayInByDay,
  WORK_TEXT_BYTES,
  withSeriesBudget,
  withWorkBudget,
} from "../src/limits";

const HORIZON = new Date("2026-03-16T12:00:00Z");

describe("withWorkBudget", () => {
  it("returns what the run returns, and the work it spent", () => {
    const result = withWorkBudget(10, HORIZON, () => {
      chargeWork(4);
      chargeText(2 * WORK_TEXT_BYTES + 1);
      return "done";
    });
    expect(result).toEqual({ ok: true, value: "done", used: 7 });
    expect(lastWorkSpent()).toBe(7);
  });

  it("stops the run before the work that would pass its budget", () => {
    let reached = false;
    const result = withWorkBudget(5, HORIZON, () => {
      chargeWork(4);
      chargeWork(2);
      reached = true;
    });
    expect(result).toEqual({ ok: false, used: 6 });
    expect(reached).toBe(false);
  });

  it("lets a series spend its share and stop, and the parse carry on", () => {
    const result = withWorkBudget(100, HORIZON, () => {
      const series = withSeriesBudget(10, () => {
        for (;;) chargeWork(1);
      });
      chargeWork(5);
      return series.ok;
    });
    expect(result).toEqual({ ok: true, value: false, used: 16 });
  });

  it("stops a series at the parse's budget when that's spent first", () => {
    const result = withWorkBudget(8, HORIZON, () =>
      withSeriesBudget(100, () => {
        for (;;) chargeWork(1);
      }),
    );
    expect(result).toEqual({ ok: false, used: 9 });
  });

  it("counts nothing outside a budget, and doesn't nest", () => {
    expect(() => chargeWork(1e12)).not.toThrow();
    expect(() => withWorkBudget(1, HORIZON, () => withWorkBudget(1, HORIZON, () => 0))).toThrow();
    expect(withWorkBudget(1, HORIZON, () => 1)).toEqual({ ok: true, value: 1, used: 0 });
  });

  it("stops ical.js expanding a rule that no date meets, which it would search for ever", () => {
    // Not a rule ./rrule.ts lets through: the budget is what stops it, if one gets past.
    const rule = ICAL.Recur.fromString("FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30");
    const result = withWorkBudget(10_000, HORIZON, () => {
      const iterator = rule.iterator(ICAL.Time.fromDateTimeString("2020-01-01T09:00:00"));
      iterator.next();
      return iterator.next();
    });
    expect(result.ok).toBe(false);
  });

  it("never lets ical.js work out a zone's changes past the year after the window", () => {
    const zone = new ICAL.Timezone(
      new ICAL.Component(
        ICAL.parse(
          [
            "BEGIN:VTIMEZONE",
            "TZID:Test/Zone",
            "BEGIN:DAYLIGHT",
            "DTSTART:20250330T010000",
            "TZOFFSETFROM:+0000",
            "TZOFFSETTO:+0100",
            "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
            "END:DAYLIGHT",
            "BEGIN:STANDARD",
            "DTSTART:20251026T020000",
            "TZOFFSETFROM:+0100",
            "TZOFFSETTO:+0000",
            "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
            "END:STANDARD",
            "END:VTIMEZONE",
          ].join("\r\n"),
        ),
      ),
    );
    const result = withWorkBudget(10_000, HORIZON, () =>
      zone.utcOffset(ICAL.Time.fromDateTimeString("9999-06-01T00:00:00")),
    );
    expect(result.ok).toBe(true);
    // ical.js covers five years past the later of the year asked about and today's: asked about
    // 9999, it would work out eight thousand years of changes.
    const changes = (zone as unknown as { changes: { year: number }[] }).changes;
    expect(changes.at(-1)?.year).toBeLessThanOrEqual(
      Math.max(2027, new Date().getUTCFullYear()) + 5,
    );
  });
});

describe("the BYDAY test ical.js's iterator runs for every day", () => {
  it("answers as ical.js's own does, for every day of two years and every kind of entry", () => {
    let compared = 0;
    for (const byDay of ["MO", "SU,SA", "1MO", "-1FR", "2TU,4TH", "5WE", "-5SU", "3SA,-2MO,WE"]) {
      for (const freq of ["MONTHLY", "YEARLY"]) {
        const iterator = ICAL.Recur.fromString(`FREQ=${freq};BYDAY=${byDay}`).iterator(
          ICAL.Time.fromDateTimeString("2026-01-01T09:00:00"),
        );
        const day = ICAL.Time.fromDateString("2026-01-01");
        while (day.year < 2028) {
          expect(iterator.is_day_in_byday(day)).toBe(originalIsDayInByDay.call(iterator, day));
          compared++;
          day.adjust(1, 0, 0, 0);
        }
      }
    }
    expect(compared).toBe(8 * 2 * 730);
  });
});
