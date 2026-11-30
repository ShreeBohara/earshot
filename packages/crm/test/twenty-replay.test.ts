import { expect, test } from "vitest";
import type { PlannedWrite } from "../src/adapter";
import { marker } from "../src/markers";
import { fakeTwenty } from "../src/testing";
import { TWENTY_ADAPTER, twentyAdapter, twentyAmount, twentyRecordId } from "../src/twenty";

async function companyWrite(): Promise<PlannedWrite> {
  return {
    index: 0,
    op: "create",
    object: "company",
    marker: await marker("a".repeat(64), 0),
    ref: null,
    properties: { name: "Replay Industries" },
    associate: [],
  };
}

test("a committed create with a lost response is recovered by concurrent workers", async () => {
  const fake = fakeTwenty();
  const ctx = fake.context();
  const write = await companyWrite();

  fake.inject("after_commit");
  await expect(TWENTY_ADAPTER.execute(write, [], ctx)).rejects.toMatchObject({
    kind: "transient",
  });

  const results = await Promise.all([
    TWENTY_ADAPTER.execute(write, [], ctx),
    TWENTY_ADAPTER.execute(write, [], ctx),
  ]);
  const recordId = twentyRecordId(write.marker);
  expect(recordId).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  expect(results).toEqual([
    expect.objectContaining({ op: "found", ref: expect.objectContaining({ id: recordId }) }),
    expect.objectContaining({ op: "found", ref: expect.objectContaining({ id: recordId }) }),
  ]);
  expect(fake.rows("companies").map((row) => row.id)).toEqual([recordId]);
});

test("an incompatible API leaves no row and performs no unkeyed fallback", async () => {
  const fake = fakeTwenty({ clientIds: false });
  const write = await companyWrite();

  await expect(TWENTY_ADAPTER.execute(write, [], fake.context())).rejects.toMatchObject({
    code: "client_id_required",
    kind: "unsupported",
    retryable: false,
  });
  expect(fake.rows("companies")).toHaveLength(0);
  expect(fake.calls.map(({ method, path }) => [method, path])).toEqual([
    ["POST", "/rest/companies"],
  ]);
});

test("a successful response must echo the requested client id", async () => {
  const fake = fakeTwenty();
  const write = await companyWrite();
  fake.inject({
    status: 201,
    body: { data: { createCompany: { id: crypto.randomUUID() } } },
  });

  await expect(TWENTY_ADAPTER.execute(write, [], fake.context())).rejects.toMatchObject({
    code: "client_id_required",
    kind: "unsupported",
    retryable: false,
  });
});

test("configuration rejects the old read-and-create mode", () => {
  expect(() =>
    // @ts-expect-error Simulate a caller passing a formerly supported setting at runtime.
    twentyAdapter({ idempotency: "readback" }),
  ).toThrow("Twenty must honor client-selected record ids");
});

test("an update cannot replace an equal-sized EUR amount with USD", async () => {
  const fake = fakeTwenty();
  const ctx = fake.context();
  const { ref } = await fake.harness().make({
    object: "deal",
    name: "Renewal",
    amount: 100,
    closeDate: "2026-12-15",
    company: null,
    stage: { stageId: "NEW", label: "New", pipelineId: null },
  });
  const amount = { amountMicros: 100_000_000, currencyCode: "EUR" };
  const changed = await fake.fetch(
    new Request(`${ctx.connection.apiBase}/rest/opportunities/${ref.id}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${fake.token}`, "content-type": "application/json" },
      body: JSON.stringify({ amount }),
    }),
  );
  expect(changed.ok).toBe(true);

  expect((await TWENTY_ADAPTER.get(ref, ["amount"], ctx))?.values.amount).toBeNull();
  await expect(
    TWENTY_ADAPTER.execute(
      {
        index: 0,
        object: "deal",
        op: "update",
        marker: await marker("b".repeat(64), 0),
        ref,
        properties: { amount: twentyAmount(120) },
        associate: [],
      },
      [],
      ctx,
    ),
  ).rejects.toMatchObject({
    kind: "unsupported",
    code: "unsupported_currency",
    field: "amount",
  });
  expect(fake.rows("opportunities")[0]?.amount).toEqual(amount);
  expect(fake.calls.filter(({ method }) => method === "PATCH")).toHaveLength(1);
});

test("the association dry run names the exact note and company that receive it", async () => {
  const fake = fakeTwenty(),
    ctx = fake.context();
  const company = await TWENTY_ADAPTER.execute(await companyWrite(), [], ctx);
  const note: PlannedWrite = {
    index: 0,
    op: "create",
    object: "note",
    marker: await marker("b".repeat(64), 0),
    ref: null,
    properties: { title: "Review", bodyV2: { markdown: "Review" } },
    associate: [],
  };
  const link: PlannedWrite = {
    index: 1,
    op: "associate",
    object: "note",
    marker: await marker("b".repeat(64), 1),
    ref: { write: 0 },
    properties: {},
    associate: [{ type: "targetCompanyId", to: company.ref }],
  };
  const preview = TWENTY_ADAPTER.requests({ v: 1, checks: [], writes: [note, link] }, ctx);
  const created = await TWENTY_ADAPTER.execute(note, [], ctx);
  await TWENTY_ADAPTER.execute(link, [created], ctx);
  const expected = { noteId: created.ref.id, targetCompanyId: company.ref.id };
  expect(preview[1]?.body).toMatchObject(expected);
  expect(fake.rows("noteTargets")).toEqual([
    expect.objectContaining(preview[1]?.body as Record<string, unknown>),
  ]);
});
