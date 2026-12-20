import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { matchIndex, matchMeeting } from "../src/match";
import { type CalendarEvent, parseCalendar } from "../src/parse";
import { SAMPLE_VIEWER, sampleCalendar } from "../src/sample";

const fixture = readFileSync(new URL("../fixtures/sample-calendar.ics", import.meta.url), "utf8");

// A Wednesday afternoon, so the sample lands in an ordinary week; its dates follow any day.
const NOW = new Date("2026-11-18T15:00:00Z");
const day = (offset: number, time: string) =>
  new Date(`${new Date(Date.UTC(2026, 10, 18 + offset)).toISOString().slice(0, 10)}T${time}Z`);

function load(now = NOW, viewerEmail: string | null = "maya@northwind.example"): CalendarEvent[] {
  const result = parseCalendar(sampleCalendar(fixture, { now, viewerEmail }), { now });
  if (!result.ok) throw new Error(`parse failed: ${result.code}`);
  return [...result.events];
}

// The demo CRM's four sample companies, and the contacts the sample invites.
const index = matchIndex({
  ownDomains: ["northwind.example"],
  ownAddresses: ["maya@northwind.example"],
  contacts: [
    { id: "ct_041", email: "signe.lindqvist@atlas-freight.example", accountId: "co_005" },
    { id: "ct_147", email: "emeka.zielinski@atlas-freight.example", accountId: "co_005" },
    { id: "ct_045", email: "dana.lee@acme-dynamics.example", accountId: "co_011" },
    { id: "ct_089", email: "preeya.nair@acme-dynamics.example", accountId: "co_011" },
    { id: "ct_005", email: "thomas.berg@globelex-systems.example", accountId: "co_027" },
    { id: "ct_091", email: "greta.costa@summit-ridge-medical.example", accountId: "co_045" },
    { id: "ct_106", email: "yara.yilmaz@summit-ridge-medical.example", accountId: "co_045" },
  ],
  companies: [
    { id: "co_005", domain: "atlas-freight.example" },
    { id: "co_011", domain: "acme-dynamics.example" },
    { id: "co_027", domain: "globelex-systems.example" },
    { id: "co_045", domain: "summit-ridge-medical.example" },
  ],
});

describe("the sample calendar", () => {
  it("puts its meetings tomorrow and later this week, in their time zones", () => {
    const events = load();
    expect(
      events.map((event) => [event.title, event.startsAt.toISOString(), event.cancelled]),
    ).toEqual([
      // 09:00 in the sample's own zone, before it moves to daylight time (UTC-5).
      ["Acme Dynamics weekly sync", day(1, "14:00:00").toISOString(), false],
      // 10:00 in Chicago (UTC-6).
      ["Atlas Freight: renewal check-in", day(1, "16:00:00").toISOString(), false],
      ["Summit Ridge Medical: pilot review", day(2, "15:00:00").toISOString(), false],
      // 14:00 in London (UTC+0 in November).
      ["Globelex Systems: security questionnaire", day(3, "14:00:00").toISOString(), false],
      ["Atlas Freight: dock walk-through", day(4, "15:00:00").toISOString(), true],
      // The same 09:00, after the change to daylight time (UTC-4): an hour earlier in UTC.
      ["Acme Dynamics weekly sync", day(8, "13:00:00").toISOString(), false],
      // Moved up from day 15, past the window, into it.
      ["Acme Dynamics weekly sync (moved up)", day(11, "14:00:00").toISOString(), false],
      // Weekly, but day 4 is excluded.
      ["Pipeline review", day(11, "16:00:00").toISOString(), false],
    ]);
  });

  it("makes the viewer and their colleagues the internal people", () => {
    const events = load();
    const review = events.find((event) => event.title === "Pipeline review");
    expect(review?.organizer?.email).toBe("maya@northwind.example");
    expect(review?.attendees.map((person) => person.email)).toEqual([
      "sam.rivera@northwind.example",
      "priya.shah@northwind.example",
    ]);
    expect(JSON.stringify(events)).not.toContain(SAMPLE_VIEWER);
  });

  it("keeps the sample's own team domain for a viewer on free mail", () => {
    const events = load(NOW, "maya@gmail.com");
    const review = events.find((event) => event.title === "Pipeline review");
    expect(review?.organizer?.email).toBe("maya@gmail.com");
    expect(review?.attendees[0]?.email).toBe("sam.rivera@your-team.example");
  });

  it("matches each meeting to its account, and the internal one to none", () => {
    const matched = load()
      .filter((event) => !event.cancelled)
      .map((event) => {
        const match = matchMeeting(event, index);
        return [
          event.title,
          match.account?.accountId ?? null,
          match.account?.reason ?? null,
          match.alsoWith.map((other) => other.accountId),
        ];
      });
    expect(matched).toEqual([
      ["Acme Dynamics weekly sync", "co_011", "contact_email", []],
      ["Atlas Freight: renewal check-in", "co_005", "contact_email", []],
      ["Summit Ridge Medical: pilot review", "co_045", "contact_email", ["co_005"]],
      ["Globelex Systems: security questionnaire", "co_027", "contact_email", []],
      ["Acme Dynamics weekly sync", "co_011", "contact_email", []],
      ["Acme Dynamics weekly sync (moved up)", "co_011", "contact_email", []],
      ["Pipeline review", null, null, []],
    ]);
    const globelex = load().find((event) => event.title.startsWith("Globelex"));
    const people = globelex ? matchMeeting(globelex, index).people : [];
    expect(people.map((person) => [person.email, person.kind])).toEqual([
      ["thomas.berg@globelex-systems.example", "contact"],
      ["procurement@globelex-systems.example", "domain"],
      ["maya@northwind.example", "internal"],
    ]);
  });

  it("lands on whatever day it's loaded", () => {
    for (const now of ["2026-01-05T08:00:00Z", "2027-03-14T23:30:00Z", "2027-10-31T00:30:00Z"]) {
      const events = load(new Date(now));
      expect(events.filter((event) => !event.cancelled)).toHaveLength(7);
      const first = events[0]?.startsAt.getTime() ?? 0;
      expect(first - new Date(now).getTime()).toBeGreaterThan(0);
      expect(first - new Date(now).getTime()).toBeLessThan(2 * 86_400_000);
    }
  });
});
