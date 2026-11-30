import { describe, expect, it } from "vitest";
import type { CrmContext, PlannedWrite } from "../../src/adapter";
import { attioAdapter } from "../../src/attio";
import { conformanceSuite } from "../../src/conformance";
import { defaultMapping } from "../../src/plan/mapping";

import { planInput, proposalView } from "../../src/testing";
import { connection, FakeAttio, goldenSchema, id } from "./fixture";

const base: PlannedWrite = {
  index: 0,
  object: "company",
  op: "create",
  marker: "es_bbbbbbbbbbbbbbbbbbbb",
  ref: null,
  associate: [],
  properties: { name: "Acme", earshot_write_id: "es_bbbbbbbbbbbbbbbbbbbb" },
};
describe("Attio contract boundaries", () => {
  it("the loss injector lets a read-only POST finish and drops the committed PUT response", async () => {
    const fake = new FakeAttio(),
      suite = conformanceSuite(() => attioAdapter(), fake, {
        changesPageSize: 3,
        limits: () => null,
        cannot: { golden: "covered by the other suite", actor: "workspace token", deletes: "scan" },
      });
    await suite.setup();
    try {
      const check = suite.groups
        .find((g) => g.id === "lost")
        ?.checks.find((c) => c.name.includes("contact.new"));
      if (!check) throw Error("missing lost-ack case");
      await check.run();
      const calls = fake.calls.filter((c) => c.path.includes("/people/records"));
      expect(calls.slice(0, 2).map((c) => c.method)).toEqual(["POST", "PUT"]);
      expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1);
    } finally {
      await suite.teardown();
    }
  });
  it("does not assert against an attribute that lost uniqueness after setup", async () => {
    const calls: string[] = [];
    const ctx: CrmContext = {
      connection,
      fetch: async (req) => {
        calls.push(req.method);
        return Response.json({
          data:
            req.method === "POST"
              ? []
              : {
                  api_slug: "earshot_write_id",
                  type: "text",
                  is_unique: false,
                  is_multiselect: false,
                  is_writable: true,
                  is_archived: false,
                },
        });
      },
    };
    await expect(attioAdapter().execute(base, [], ctx)).rejects.toMatchObject({
      kind: "unsupported",
    });
    expect(calls).toEqual(["POST", "GET"]);
  });
  it("requires the exact marker on the right linked record and follows the offset", async () => {
    const marker = base.marker,
      target = { object: "company" as const, id: id(40), url: null },
      other = id(41),
      offsets: string[] = [];
    const ctx: CrmContext = {
      connection,
      fetch: async (req) => {
        const u = new URL(req.url),
          offset = u.searchParams.get("offset") ?? "";
        offsets.push(offset);
        expect(u.searchParams.get("linked_record_id")).toBe(target.id);
        const item = (k: number, record: string, body: string, object = id(3)) => ({
          id: { workspace_id: connection.accountId, task_id: id(k) },
          content_plaintext: body,
          linked_records: [{ target_object_id: object, target_record_id: record }],
        });
        const line = `via Earshot · ref ${marker}`;
        return Response.json({
          data:
            offset === "0"
              ? Array.from({ length: 100 }, (_, i) =>
                  i === 0
                    ? item(70, target.id, line, "people")
                    : item(
                        70 + i,
                        i % 2 ? other : target.id,
                        i % 2 ? line : `quoted ref ${marker}`,
                      ),
                )
              : [item(175, target.id, line)],
        });
      },
    };
    expect(
      await attioAdapter().reconcile(
        { ...base, object: "task", associate: [{ to: target, type: id(3) }] },
        [],
        ctx,
      ),
    ).toMatchObject({ op: "found", ref: { id: id(175) } });
    expect(offsets).toEqual(["0", "100"]);
  });
  it("distinguishes inactive, workspace and user-level credentials and pins its origin", async () => {
    const make = (response: unknown): CrmContext => ({
      connection,
      fetch: async () => Response.json(response),
    });
    const a = attioAdapter();
    await expect(a.verify(make({ active: false }))).rejects.toMatchObject({ kind: "auth" });
    const data = {
      active: true,
      scope: "note:read-write task:read-write",
      workspace_id: connection.accountId,
      authorized_by_workspace_member_id: id(42),
      sub: "opaque-user-subject",
    };
    expect(await a.verify(make({ ...data, token_level: "workspace" }))).toMatchObject({
      actor: null,
    });
    expect(await a.verify(make({ ...data, token_level: "user" }))).toMatchObject({
      actor: { id: id(42) },
      scopes: ["note:read-write", "task:read-write"],
    });
    await expect(
      a.verify({
        ...make(data),
        connection: { ...connection, apiBase: "https://elsewhere.invalid" },
      }),
    ).rejects.toMatchObject({ kind: "forbidden" });
  });
});

it("pages native queries across 100 records and starts a fresh scan after completing a pass", async () => {
  const fake = new FakeAttio();
  for (let i = 0; i < 103; i++) await fake.make({ object: "company", name: `Company ${i}` });
  const adapter = attioAdapter({ pageSize: 100 });
  const page = await adapter.changes(null, fake.context());
  expect(page.more).toBe(true);
  expect(page.changes).toHaveLength(100);
  const tail = await adapter.changes(page.cursor, fake.context());
  expect(tail.more).toBe(false);
  expect(tail.changes).toHaveLength(3);
  expect(new Set([...page.changes, ...tail.changes].map((c) => c.ref.id)).size).toBe(103);
  expect(
    fake.calls.some(
      (r) =>
        r.path === "/v2/objects/companies/records/query" &&
        (r.body as { offset: number }).offset === 100,
    ),
  ).toBe(true);
  const first = page.changes[0];
  if (!first) throw Error("missing fixture");
  await fake.edit(first.ref, { field: "name", value: "Renamed" });
  const one = await adapter.changes(tail.cursor, fake.context());
  const two = await adapter.changes(one.cursor, fake.context());
  expect([...one.changes, ...two.changes].find((c) => c.ref.id === first.ref.id)?.name).toBe(
    "Renamed",
  );
});

it("requires a verified unique attribute even for a contact created from only a name", () => {
  const adapter = attioAdapter(),
    schema = {
      ...goldenSchema,
      properties: goldenSchema.properties.filter(
        (p) => p.object !== "contact" || p.name !== "earshot_write_id",
      ),
    };
  const proposal = proposalView(
    "contact",
    { name: "Alex Lee" },
    { new: { kind: "contact", words: "Alex Lee" } },
  );
  const input = planInput({
    proposal,
    schema,
    mapping: defaultMapping(schema, adapter.capabilities),
    key: "0".repeat(64),
    markers: [base.marker],
  });
  expect(adapter.plan(input)).toMatchObject({ ok: false, kind: "unsupported" });
  expect(adapter.plan({ ...input, schema: goldenSchema })).toMatchObject({ ok: true });
});

it("rejects workspace drift before a name-only create and classifies Attio's concurrent-write 409 for retry", async () => {
  const adapter = attioAdapter(),
    fake = new FakeAttio();
  const changed: CrmContext = {
    connection,
    fetch: async (req, cost) =>
      new URL(req.url).pathname === "/v2/self"
        ? Response.json({ active: true, workspace_id: id(903) })
        : fake.context().fetch(req, cost),
  };
  await expect(adapter.execute(base, [], changed)).rejects.toMatchObject({ kind: "forbidden" });
  expect(fake.calls.some((c) => c.method === "PUT")).toBe(false);
  const conflict: CrmContext = {
    connection,
    fetch: async (req, cost) =>
      req.method === "PUT"
        ? Response.json({ code: "concurrent_write_conflict" }, { status: 409 })
        : fake.context().fetch(req, cost),
  };
  await expect(adapter.execute(base, [], conflict)).rejects.toMatchObject({
    kind: "transient",
    status: 409,
    retryable: true,
  });
});
