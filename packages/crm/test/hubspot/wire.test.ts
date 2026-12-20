import { describe, expect, it } from "vitest";
import type { CrmContext, PlannedWrite } from "../../src/adapter";
import { hubspotAdapter } from "../../src/hubspot";
import { defaultMapping } from "../../src/plan/mapping";
import { mirrorRef, planInput, proposalView } from "../../src/testing";
import { connection, FakeHubSpot, fixtureSchema } from "./fixture";

const adapter = hubspotAdapter({ pageSize: 2 });
const write: PlannedWrite = {
  index: 0,
  op: "create",
  object: "contact",
  marker: "es_aaaaaaaaaaaaaaaaaaaa",
  properties: { firstname: "Ada", earshot_write_id: "es_aaaaaaaaaaaaaaaaaaaa" },
  ref: null,
  associate: [],
};
function override(fn: CrmContext["fetch"]): CrmContext {
  return { connection, fetch: fn };
}
describe("HubSpot response and paging boundaries", () => {
  it("reads the next owner page and uses the unlabeled provider-defined association in its source direction", async () => {
    const fake = new FakeHubSpot(),
      seen: string[] = [];
    const ctx = override(async (req, cost) => {
      const u = new URL(req.url);
      if (u.pathname === "/crm/owners/2026-09") {
        seen.push(u.search);
        return Response.json(
          u.searchParams.has("after")
            ? { results: [{ id: "2", email: "two@example.test" }] }
            : {
                results: [{ id: "1" }],
                paging: { next: { after: "other:page", link: "https://example.invalid/" } },
              },
        );
      }
      if (u.pathname.endsWith("/notes/deals/labels"))
        return Response.json({
          results: [
            { category: "USER_DEFINED", typeId: 90, label: "VIP" },
            { category: "HUBSPOT_DEFINED", typeId: 214, label: null },
          ],
        });
      if (u.pathname.includes("/properties/") && u.pathname.includes("/contacts/"))
        return Response.json({ type: "string", name: "earshot_write_id", hasUniqueValue: false });
      return fake.context().fetch(req, cost);
    });
    const schema = await adapter.schema(ctx);
    expect(seen).toEqual(["?limit=100", "?limit=100&after=other%3Apage"]);
    expect(schema.owners.map((o) => o.ownerId)).toEqual(["1", "2"]);
    expect(schema.associations).toContainEqual({ from: "note", to: "deal", type: 214 });
    expect(schema.properties).toContainEqual({
      object: "contact",
      name: "earshot_write_id",
      unique: false,
    });
  });
  it("reads whether each deal stage closes its deal, where HubSpot says", async () => {
    const fake = new FakeHubSpot();
    const ctx = override(async (req, cost) =>
      new URL(req.url).pathname === "/crm/pipelines/2026-09/deals"
        ? Response.json({
            results: [
              {
                id: "default",
                stages: [
                  { id: "contractsent", label: "Contract sent", metadata: { isClosed: "false" } },
                  { id: "closedwon", label: "Closed won", metadata: { isClosed: "true" } },
                ],
              },
              {
                id: "75e8",
                stages: [
                  {
                    id: "1001",
                    label: "Signed",
                    metadata: { isClosed: "true", probability: "1.0" },
                  },
                  { id: "1002", label: "Legacy", metadata: {} },
                  { id: "1003", label: "Intake" },
                ],
              },
            ],
          })
        : fake.context().fetch(req, cost),
    );
    expect((await adapter.schema(ctx)).stages).toEqual([
      { stageId: "contractsent", pipelineId: "default", label: "Contract sent", closed: false },
      { stageId: "closedwon", pipelineId: "default", label: "Closed won", closed: true },
      { stageId: "1001", pipelineId: "75e8", label: "Signed", closed: true },
      { stageId: "1002", pipelineId: "75e8", label: "Legacy" },
      { stageId: "1003", pipelineId: "75e8", label: "Intake" },
    ]);
  });
  it.each([
    { status: "PENDING", results: [] },
    { status: "COMPLETE", numErrors: 1, results: [] },
    {
      status: "COMPLETE",
      results: [{ id: "3", new: true, properties: { earshot_write_id: "wrong" } }],
    },
  ])("requires a single complete upsert receipt matching its marker", async (response) => {
    const ctx = override(async (req) =>
      req.method === "GET"
        ? Response.json({}, { status: 404 })
        : Response.json(response, { status: 207 }),
    );
    await expect(adapter.execute(write, [], ctx)).rejects.toMatchObject({ kind: "unknown" });
  });
  it("treats batch upsert's new=false as recovery even if the marker GET did not find the record", async () => {
    const ctx = override(async (req) =>
      req.method === "GET"
        ? Response.json({}, { status: 404 })
        : Response.json({
            status: "COMPLETE",
            results: [{ id: "19", new: false, properties: write.properties }],
          }),
    );
    expect(await adapter.execute(write, [], ctx)).toMatchObject({ op: "found", ref: { id: "19" } });
  });
  it("never transmits to an alternate origin or patches the amount of a non-USD deal", async () => {
    const calls: string[] = [];
    const fetch: CrmContext["fetch"] = async (req) => {
      calls.push(req.method);
      return Response.json({ id: "7", properties: { deal_currency_code: "EUR" } });
    };
    await expect(
      adapter.verify({
        connection: { ...connection, apiBase: "https://elsewhere.invalid" },
        fetch,
      }),
    ).rejects.toMatchObject({ kind: "forbidden" });
    const ref = { object: "deal" as const, id: "7", url: null };
    await expect(
      adapter.execute(
        { ...write, object: "deal", op: "update", ref, properties: { amount: "12" } },
        [],
        override(fetch),
      ),
    ).rejects.toMatchObject({ kind: "unsupported", field: "amount" });
    expect(calls).toEqual(["GET"]);
  });
  it("follows association cursors and requires the full marker line on the linked activity", async () => {
    const mark = write.marker,
      seen: string[] = [];
    const ctx = override(async (req) => {
      const url = new URL(req.url);
      seen.push(url.pathname + url.search);
      if (url.pathname.endsWith("/associations/notes"))
        return Response.json(
          url.searchParams.has("after")
            ? { results: [{ toObjectId: "22" }] }
            : { results: [{ toObjectId: "21" }], paging: { next: { after: "A&B" } } },
        );
      const id = url.pathname.endsWith("/21") ? "21" : "22";
      return Response.json({
        id,
        properties: {
          hs_note_body: id === "21" ? `Quoted ref ${mark}` : `A note.\n\nvia Earshot · ref ${mark}`,
        },
      });
    });
    const result = await adapter.reconcile(
      {
        ...write,
        object: "note",
        associate: [{ to: { object: "deal", id: "6", url: null }, type: 214 }],
      },
      [],
      ctx,
    );
    expect(result).toMatchObject({ op: "found", ref: { id: "22" } });
    expect(seen).toContain("/crm/objects/2026-09/deals/6/associations/notes?limit=100&after=A%26B");
  });
  it("traverses tied timestamps across object types beyond one page, in order without offsets", async () => {
    const fake = new FakeHubSpot();
    for (let n = 0; n < 5; n++) await fake.make({ object: "company", name: `Company ${n}` });
    for (let n = 0; n < 3; n++)
      await fake.make({
        object: "contact",
        name: `Contact ${n}`,
        title: "",
        email: "",
        phone: "",
        company: null,
      });
    for (const row of fake.rows.values()) row.updated = Date.parse("2026-01-01T00:00:00Z");
    const ids: string[] = [];
    let cursor: string | null = null,
      more = true;
    for (let page = 0; more && page < 20; page++) {
      const result = await adapter.changes(cursor, fake.context());
      cursor = result.cursor;
      more = result.more;
      ids.push(...result.changes.map((c) => c.ref.id));
    }
    expect(more).toBe(false);
    expect(ids).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    expect(fake.calls.every((c) => !Object.hasOwn(c.body as object, "after"))).toBe(true);
  });
});

it("refuses a new record with no unique marker and a native meeting with no mapped owner", () => {
  const common = {
    schema: fixtureSchema,
    mapping: defaultMapping(fixtureSchema, adapter.capabilities),
    key: "0".repeat(64),
    markers: [write.marker, "es_bbbbbbbbbbbbbbbbbbbb", "es_cccccccccccccccccccc"],
  };
  const contact = proposalView(
    "contact",
    { name: "Dana Lee" },
    { new: { kind: "contact", words: "Dana Lee" } },
  );
  expect(
    adapter.plan(
      planInput({ ...common, schema: { ...fixtureSchema, properties: [] }, proposal: contact }),
    ),
  ).toMatchObject({ ok: false, kind: "unsupported" });
  const company = mirrorRef({ object: "company", id: "7", url: null }, "Company", "e_company");
  const meeting = proposalView(
    "meeting",
    { title: "Planning", date: "2027-01-03", time: "11:00" },
    { linked: company },
  );
  expect(
    adapter.plan(
      planInput({
        ...common,
        mapping: {
          ...common.mapping,
          destinations: { ...common.mapping.destinations, meeting: "meeting" },
        },
        proposal: meeting,
        target: company,
      }),
    ),
  ).toMatchObject({ ok: false, field: "owner" });
});
