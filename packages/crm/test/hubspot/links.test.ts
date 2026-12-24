import type { ExternalRef } from "@earshot/core";
import { describe, expect, it } from "vitest";
import type { CrmContext } from "../../src/adapter";
import { hubspotAdapter } from "../../src/hubspot";
import { FakeHubSpot, fixtureSchema } from "./fixture";

// Which company a contact or a deal belongs to (docs/adr/0080). HubSpot's search answers no links,
// so a page of changes asks the associations API for them.
const adapter = hubspotAdapter();
const batch = (kind: string) => `/crm/associations/2026-09/${kind}/companies/batch/read`;

async function company(crm: FakeHubSpot, name: string): Promise<ExternalRef> {
  return (await crm.make({ object: "company", name })).ref;
}
async function contact(crm: FakeHubSpot, name: string, of: ExternalRef | null = null) {
  const made = await crm.make({
    object: "contact",
    name,
    title: "Buyer",
    email: `${name.toLowerCase()}@example.test`,
    phone: "+13125550103",
    company: of,
  });
  return made.ref;
}
async function deal(crm: FakeHubSpot, name: string, of: ExternalRef | null = null) {
  const [stage] = fixtureSchema.stages;
  if (!stage) throw Error("no fixture stage");
  return (
    await crm.make({
      object: "deal",
      name,
      stage,
      amount: 900,
      closeDate: "2027-01-31",
      company: of,
    })
  ).ref;
}
/** The company each record of one pass names, by the record's name. */
async function companies(ctx: CrmContext, from: string | null = null) {
  const named: Record<string, unknown> = {};
  let cursor = from;
  for (let more = true; more; ) {
    const page = await adapter.changes(cursor, ctx);
    for (const change of page.changes)
      if (change.ref.object !== "company") named[String(change.name)] = change.values.companyId;
    ({ cursor, more } = page);
  }
  return { named, cursor };
}

describe("the company of a HubSpot contact or deal", () => {
  it("asks once a page for the contacts and once for the deals, and takes the primary company", async () => {
    const crm = new FakeHubSpot();
    const first = await company(crm, "First"),
      second = await company(crm, "Second");
    const dana = await contact(crm, "Dana"),
      alex = await contact(crm, "Alex"),
      renewal = await deal(crm, "Renewal", first);
    crm.link(dana, second, first);

    expect((await companies(crm.context())).named).toEqual({
      Dana: second.id,
      Alex: null,
      Renewal: first.id,
    });
    const asked = crm.calls.filter((c) => c.pathname.endsWith("/batch/read"));
    expect(asked).toEqual([
      {
        method: "POST",
        pathname: batch("contacts"),
        body: { inputs: [{ id: dana.id }, { id: alex.id }] },
      },
      { method: "POST", pathname: batch("deals"), body: { inputs: [{ id: renewal.id }] } },
    ]);
  });

  it("takes the lowest id where no company is primary, however many answers they come in", async () => {
    const crm = new FakeHubSpot();
    const all: ExternalRef[] = [];
    for (let n = 0; n < 12; n++) all.push(await company(crm, `Company ${n}`));
    const dana = await contact(crm, "Dana");
    // Ids 9 to 12, highest first: "9" is the lowest number and the highest text.
    const [ninth, tenth, eleventh, twelfth] = all.slice(8);
    if (!ninth || !tenth || !eleventh || !twelfth) throw Error("missing fixtures");
    crm.link(dana, twelfth, eleventh, tenth, ninth);
    crm.noPrimary = true;
    crm.linksPerPage = 1;

    expect((await companies(crm.context())).named).toEqual({ Dana: "9" });
    const asked = crm.calls.filter((c) => c.pathname === batch("contacts")).map((c) => c.body);
    expect(asked).toEqual([
      { inputs: [{ id: dana.id }] },
      { inputs: [{ id: dana.id, after: "1" }] },
      { inputs: [{ id: dana.id, after: "2" }] },
      { inputs: [{ id: dana.id, after: "3" }] },
    ]);
  });

  it("stops at the primary company of a record with many", async () => {
    const crm = new FakeHubSpot();
    const first = await company(crm, "First"),
      second = await company(crm, "Second");
    crm.link(await contact(crm, "Dana"), second, first);
    crm.linksPerPage = 1;
    expect((await companies(crm.context())).named).toEqual({ Dana: second.id });
    expect(crm.calls.filter((c) => c.pathname === batch("contacts"))).toHaveLength(1);
  });

  it("says a contact has no company once it left the one it had", async () => {
    const crm = new FakeHubSpot();
    const dana = await contact(crm, "Dana", await company(crm, "First"));
    const { named, cursor } = await companies(crm.context());
    expect(named).toEqual({ Dana: "1" });
    crm.link(dana);
    await crm.edit(dana, { field: "title", value: "Consultant" });
    expect((await companies(crm.context(), cursor)).named).toEqual({ Dana: null });
  });

  it("reads the page again when HubSpot couldn't read a link, instead of saying there is none", async () => {
    const crm = new FakeHubSpot();
    await contact(crm, "Dana", await company(crm, "First"));
    const answers = (error: Record<string, unknown>): CrmContext => ({
      ...crm.context(),
      fetch: (req, cost) =>
        new URL(req.url).pathname.endsWith("/batch/read")
          ? Promise.resolve(
              Response.json(
                { status: "COMPLETE", results: [], numErrors: 1, errors: [error] },
                { status: 207 },
              ),
            )
          : crm.context().fetch(req, cost),
    });
    for (const error of [
      { status: "error", category: "INTERNAL_ERROR" },
      { status: "error", category: "OBJECT_NOT_FOUND" },
    ])
      await expect(adapter.changes(null, answers(error))).rejects.toMatchObject({
        kind: "transient",
      });
    const none = {
      category: "OBJECT_NOT_FOUND",
      subCategory: "crm.associations.NO_ASSOCIATIONS_FOUND",
    };
    expect((await companies(answers(none))).named).toEqual({ Dana: null });
  });

  it("reads everything once more for a connection copied before links were, then only what changes", async () => {
    const crm = new FakeHubSpot();
    const first = await company(crm, "First");
    const dana = await contact(crm, "Dana", first),
      renewal = await deal(crm, "Renewal", first);
    const lastYear = Date.parse("2025-06-01T00:00:00Z");
    for (const row of crm.rows.values()) row.updated = lastYear;
    const until = Date.now() - 60_000;
    // Where version 1 stopped: after a whole pass, and in the middle of one.
    for (const old of [
      { v: 1, until, finished: true },
      { v: 1, until, at: lastYear, kind: 1, id: dana.id },
    ]) {
      const { named, cursor } = await companies(crm.context(), JSON.stringify(old));
      expect(named).toEqual({ Dana: first.id, Renewal: first.id });
      await crm.edit(renewal, { field: "amount", value: 950 });
      expect((await companies(crm.context(), cursor)).named).toEqual({ Renewal: first.id });
      for (const row of crm.rows.values()) row.updated = lastYear;
    }
  });
});
