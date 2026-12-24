import type { ExternalRef } from "@earshot/core";
import { describe, expect, it } from "vitest";
import type { CrmContext } from "../../src/adapter";
import { attioAdapter } from "../../src/attio";
import { FakeAttio, fixtureSchema } from "./fixture";

// Which company a person or a deal belongs to (docs/adr/0080): one of the record's own values.
const adapter = attioAdapter();

async function world() {
  const crm = new FakeAttio();
  const [stage] = fixtureSchema.stages;
  if (!stage) throw Error("no fixture stage");
  const company = async (name: string) => (await crm.make({ object: "company", name })).ref;
  const first = await company("First"),
    second = await company("Second");
  const person = { title: "Buyer", email: "dana@example.test", phone: "+13125550104" };
  const dana = (await crm.make({ object: "contact", name: "Dana", ...person, company: first })).ref;
  const renewal = (
    await crm.make({
      object: "deal",
      name: "Renewal",
      stage,
      amount: 900,
      closeDate: "2027-01-31",
      company: first,
    })
  ).ref;
  return { crm, first, second, dana, renewal };
}
/** The company each person and deal of one pass names, by the record's name. */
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

describe("the company of an Attio person or deal", () => {
  it("comes with the record, for a connection that was copied before links were too", async () => {
    const { crm, first } = await world();
    const linked = { Dana: first.id, Renewal: first.id };
    expect((await companies(crm.context())).named).toEqual(linked);
    // Every pass reads every record, so an earlier version's cursor needs no fresh start.
    expect((await companies(crm.context(), "full:v1")).named).toEqual(linked);
  });

  it("follows a person to another company", async () => {
    const { crm, first, second, dana } = await world();
    const { cursor } = await companies(crm.context());
    crm.link(dana, second);
    expect((await companies(crm.context(), cursor)).named).toEqual({
      Dana: second.id,
      Renewal: first.id,
    });
  });

  it("names one company, always the same, where a workspace lets a record have several", async () => {
    const { crm, first, second, renewal } = await world();
    const one = [first.id, second.id].sort()[0];
    crm.link(renewal, second, first);
    expect((await companies(crm.context())).named.Renewal).toBe(one);
    crm.link(renewal, first, second);
    expect((await companies(crm.context())).named.Renewal).toBe(one);
  });

  it("names none for a reference to something other than a company", async () => {
    const { crm, dana } = await world();
    const row = crm.rows.get(dana.id);
    if (!row) throw Error("fixture missing");
    const elsewhere: ExternalRef = { ...dana, object: "contact" };
    row.properties.company = [{ target_object: "people", target_record_id: elsewhere.id }];
    expect((await companies(crm.context())).named.Dana).toBeNull();
  });
});
