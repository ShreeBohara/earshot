import { describe, expect, it } from "vitest";
import { type MatchDirectory, matchIndex, matchMeeting } from "../src/match";
import type { CalendarPerson } from "../src/parse";

const ATLAS = "00000000-0000-4000-8000-000000000005";
const ACME = "00000000-0000-4000-8000-000000000011";
const GLOBELEX = "00000000-0000-4000-8000-000000000027";

const directory: MatchDirectory = {
  ownDomains: ["seller.example", "gmail.com"],
  ownAddresses: ["rep@seller.example", "founder@gmail.com"],
  contacts: [
    { id: "contact-signe", email: "Signe.Lindqvist@atlas-freight.example", accountId: ATLAS },
    { id: "contact-emeka", email: "emeka.zielinski@atlas-freight.example", accountId: ATLAS },
    { id: "contact-dana", email: "dana.lee@acme-dynamics.example", accountId: ACME },
    { id: "contact-personal", email: "dana.private@gmail.com", accountId: ACME },
    { id: "contact-loose", email: "free.agent@globelex-systems.example", accountId: null },
  ],
  companies: [
    { id: ATLAS, domain: "atlas-freight.example" },
    { id: ACME, domain: "https://www.Acme-Dynamics.example/about" },
    { id: GLOBELEX, domain: "globelex-systems.example" },
    { id: "company-free", domain: "gmail.com" },
    { id: "company-self", domain: "seller.example" },
    { id: "company-nodomain", domain: null },
  ],
};

const people = (organizer: string | null, ...attendees: string[]) => ({
  organizer: organizer === null ? null : ({ email: organizer, name: null } as CalendarPerson),
  attendees: attendees.map((email) => ({ email, name: null })),
});

describe("matchMeeting", () => {
  const index = matchIndex(directory);

  it("links a contact's exact address to their company", () => {
    const match = matchMeeting(
      people("rep@seller.example", "signe.lindqvist@atlas-freight.example"),
      index,
    );
    expect(match.account).toEqual({
      accountId: ATLAS,
      reason: "contact_email",
      attendees: [
        {
          email: "signe.lindqvist@atlas-freight.example",
          name: null,
          organizer: false,
          kind: "contact",
          accountId: ATLAS,
          contactId: "contact-signe",
        },
      ],
    });
    expect(match.alsoWith).toEqual([]);
    expect(match.people.map((person) => person.kind)).toEqual(["internal", "contact"]);
  });

  it("links an address at a company's domain, or a subdomain of it", () => {
    for (const email of [
      "procurement@globelex-systems.example",
      "it@eu.globelex-systems.example",
    ]) {
      const match = matchMeeting(people("rep@seller.example", email), index);
      expect(match.account?.accountId).toBe(GLOBELEX);
      expect(match.account?.reason).toBe("domain");
      expect(match.account?.attendees[0]?.contactId).toBeNull();
    }
  });

  it("reads a company's domain however the CRM holds it", () => {
    const match = matchMeeting(people(null, "someone@acme-dynamics.example"), index);
    expect(match.account?.accountId).toBe(ACME);
  });

  it("doesn't match a domain that only ends like a company's", () => {
    const match = matchMeeting(people(null, "x@notatlas-freight.example"), index);
    expect(match.account).toBeNull();
    expect(match.people[0]?.kind).toBe("unmatched");
  });

  it("ignores the workspace's own domains, subdomains, and members' addresses", () => {
    const match = matchMeeting(
      people(
        "rep@seller.example",
        "colleague@seller.example",
        "ops@eu.seller.example",
        "founder@gmail.com",
      ),
      index,
    );
    expect(match.account).toBeNull();
    expect(match.people.map((person) => person.kind)).toEqual([
      "internal",
      "internal",
      "internal",
      "internal",
    ]);
  });

  it("never links by a free-mail domain, but a contact's free-mail address still links", () => {
    const stranger = matchMeeting(people(null, "someone@gmail.com", "x@outlook.com"), index);
    expect(stranger.account).toBeNull();
    expect(stranger.people.map((person) => person.kind)).toEqual(["unmatched", "unmatched"]);
    const contact = matchMeeting(people(null, "Dana.Private@Gmail.com"), index);
    expect(contact.account?.accountId).toBe(ACME);
    expect(contact.account?.reason).toBe("contact_email");
  });

  it("lets a contact of no company link one by their domain", () => {
    const match = matchMeeting(people(null, "free.agent@globelex-systems.example"), index);
    expect(match.account?.accountId).toBe(GLOBELEX);
    expect(match.account?.reason).toBe("domain");
    expect(match.account?.attendees[0]?.contactId).toBe("contact-loose");
  });

  it("gives the meeting to the company with the most people, the rest as also-with", () => {
    const match = matchMeeting(
      people(
        "dana.lee@acme-dynamics.example",
        "signe.lindqvist@atlas-freight.example",
        "emeka.zielinski@atlas-freight.example",
        "rep@seller.example",
      ),
      index,
    );
    expect(match.account?.accountId).toBe(ATLAS);
    expect(match.account?.attendees.map((person) => person.contactId)).toEqual([
      "contact-signe",
      "contact-emeka",
    ]);
    expect(match.alsoWith.map((other) => other.accountId)).toEqual([ACME]);
    expect(match.alsoWith[0]?.attendees[0]?.organizer).toBe(true);
    expect(match.needsTieBreak).toBe(false);
  });

  it("settles a tie by the most recent debrief, then by id, and says when it needs one", () => {
    const meeting = people(
      null,
      "dana.lee@acme-dynamics.example",
      "procurement@globelex-systems.example",
    );
    const unsettled = matchMeeting(meeting, index);
    expect(unsettled.needsTieBreak).toBe(true);
    expect(unsettled.account?.accountId).toBe(ACME);

    const recentGlobelex = matchIndex({
      ...directory,
      lastDebriefAt: new Map([
        [ACME, "2026-02-01T10:00:00.000Z"],
        [GLOBELEX, "2026-02-20T10:00:00.000Z"],
      ]),
    });
    const settled = matchMeeting(meeting, recentGlobelex);
    expect(settled.needsTieBreak).toBe(false);
    expect(settled.account?.accountId).toBe(GLOBELEX);
    expect(settled.alsoWith.map((other) => other.accountId)).toEqual([ACME]);

    const onlyAcme = matchIndex({
      ...directory,
      lastDebriefAt: new Map([[ACME, "2025-01-01T00:00:00.000Z"]]),
    });
    expect(matchMeeting(meeting, onlyAcme).account?.accountId).toBe(ACME);
    const neither = matchIndex({ ...directory, lastDebriefAt: new Map() });
    expect(matchMeeting(meeting, neither).account?.accountId).toBe(ACME);
  });

  it("prefers the most specific company domain", () => {
    const nested = matchIndex({
      ...directory,
      companies: [
        ...directory.companies,
        { id: "acme-europe", domain: "eu.acme-dynamics.example" },
      ],
    });
    expect(
      matchMeeting(people(null, "a@eu.acme-dynamics.example"), nested).account?.accountId,
    ).toBe("acme-europe");
    expect(matchMeeting(people(null, "a@acme-dynamics.example"), nested).account?.accountId).toBe(
      ACME,
    );
  });

  it("counts each person once, and skips what isn't an address", () => {
    const match = matchMeeting(
      {
        organizer: { email: "dana.lee@acme-dynamics.example", name: "Dana" },
        attendees: [
          { email: "DANA.LEE@acme-dynamics.example", name: "Dana Lee" },
          { email: "not an address", name: null },
        ],
      },
      index,
    );
    expect(match.people).toHaveLength(1);
    expect(match.people[0]?.name).toBe("Dana");
  });

  it("ignores companies at free-mail or own domains, and ones with none", () => {
    expect(index.companies.map((company) => company.id).sort()).toEqual(
      [ACME, ATLAS, GLOBELEX].sort(),
    );
  });
});
