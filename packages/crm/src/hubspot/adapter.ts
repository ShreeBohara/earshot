import type { ExternalRef } from "@earshot/core";
import type { CrmAdapter, CrmContext, PlannedWrite, WriteOutcome, WriteRef } from "../adapter";
import { CrmError } from "../errors";
import { activityLine, markerInBody } from "../plan/line";
import { outcomeRef, previewOf, previewRef, type RequestSpec } from "../render";
import {
  after,
  bodyField,
  call,
  invalid,
  list,
  MARKER,
  maybe,
  numericId,
  obj,
  pin,
  plural,
  ROOT,
  recordPath,
  ref,
  value,
} from "./api";
import { changes } from "./changes";
import { capabilities, plan } from "./plan";
import { accountPath, schema } from "./schema";

function spec(w: PlannedWrite, resolve: (r: WriteRef) => ExternalRef): RequestSpec {
  if (w.op === "create") {
    const path = `${ROOT}/${plural[w.object]}`;
    if (w.object in bodyField) {
      return {
        method: "POST",
        path,
        body: {
          properties: w.properties,
          associations: w.associate.map((l) => ({
            to: { id: resolve(l.to).id },
            types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: l.type }],
          })),
        },
      };
    }
    return {
      method: "POST",
      path: `${path}/batch/upsert`,
      body: { inputs: [{ idProperty: MARKER, id: w.marker, properties: w.properties }] },
    };
  }
  if (!w.ref) return invalid();
  const source = resolve(w.ref),
    path = recordPath(source.object, source.id);
  if (w.op === "update") return { method: "PATCH", path, body: { properties: w.properties } };
  const link = w.associate[0];
  if (!link || w.associate.length !== 1) return invalid();
  const to = resolve(link.to);
  return {
    method: "PUT",
    path: `${path}/associations/${plural[to.object]}/${encodeURIComponent(to.id)}`,
    body: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: link.type }],
  };
}
async function reconcile(
  w: PlannedWrite,
  done: readonly WriteOutcome[],
  ctx: CrmContext,
): Promise<WriteOutcome | null> {
  if (w.op !== "create") return null;
  const found = (id: unknown): WriteOutcome => ({
    index: w.index,
    op: "found",
    ref: ref(w.object, id, ctx),
  });
  if (!(w.object in bodyField)) {
    const row = await maybe(
      ctx,
      `${recordPath(w.object, w.marker)}?idProperty=${MARKER}&properties=${MARKER}`,
    );
    if (row === null) return null;
    if (obj(row.properties)[MARKER] !== w.marker) return invalid();
    return found(row.id);
  }
  const link = w.associate[0];
  if (!link || w.associate.length !== 1) return invalid();
  const target = outcomeRef(link.to, done);
  const field = bodyField[w.object as keyof typeof bodyField];
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page = await call(ctx, {
      method: "GET",
      path: `${recordPath(target.object, target.id)}/associations/${plural[w.object]}?limit=100${cursor === null ? "" : `&after=${encodeURIComponent(cursor)}`}`,
    });
    for (const entry of list(page.results)) {
      const id = numericId(entry.toObjectId);
      const row = await maybe(ctx, `${recordPath(w.object, id)}?properties=${field}`);
      if (!row) continue;
      const body = obj(row.properties)[field];
      if (numericId(row.id) !== id) return invalid();
      if (
        typeof body === "string" &&
        body.includes(activityLine(w.marker)) &&
        markerInBody(body) === w.marker
      )
        return found(id);
    }
    cursor = after(page);
    if (cursor !== null) {
      if (seen.has(cursor) || seen.size >= 9)
        throw new CrmError(
          "unsupported",
          "HubSpot activity reconciliation exceeded its association page budget",
        );
      seen.add(cursor);
    }
  } while (cursor !== null);
  return null;
}
async function requireUsd(properties: Record<string, unknown>, ctx: CrmContext) {
  const currency =
    properties.deal_currency_code ||
    (await call(ctx, { method: "GET", path: accountPath })).companyCurrency;
  if (currency !== "USD")
    throw new CrmError("unsupported", "HubSpot deal amounts require a USD deal", {
      field: "amount",
    });
}
export function hubspotAdapter(options: { pageSize?: number } = {}): CrmAdapter {
  const pageSize = options.pageSize ?? 100;
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100)
    throw new RangeError("HubSpot page size must be between 1 and 100");
  return {
    provider: "hubspot",
    capabilities,
    plan,
    requests(plan, ctx) {
      pin(ctx);
      return plan.writes.map((w) =>
        previewOf(
          spec(w, (r) => previewRef(r, plan)),
          ctx,
          { credential: true },
        ),
      );
    },
    async verify(ctx) {
      const info = await call(ctx, { method: "GET", path: accountPath });
      return { accountId: numericId(info.portalId), accountName: null, actor: null, scopes: [] };
    },
    schema,
    async get(target, fields, ctx) {
      const requested =
        target.object === "deal" && fields.includes("amount")
          ? [...fields, "deal_currency_code"]
          : fields;
      const row = await maybe(
        ctx,
        `${recordPath(target.object, target.id)}?properties=${encodeURIComponent(requested.join(","))}`,
      );
      if (!row) return null;
      if (numericId(row.id) !== target.id) return invalid();
      const properties = obj(row.properties);
      if (requested.includes("deal_currency_code")) await requireUsd(properties, ctx);
      return {
        ref: ref(target.object, row.id, ctx),
        values: Object.fromEntries(fields.map((f) => [f, value(f, properties[f])])),
      };
    },
    reconcile,
    async execute(w, done, ctx) {
      const prior = await reconcile(w, done, ctx);
      if (prior) return prior;
      if (w.op === "update" && w.ref && w.object === "deal" && w.properties.amount !== undefined) {
        const target = outcomeRef(w.ref, done);
        const live = await call(ctx, {
          method: "GET",
          path: `${recordPath("deal", target.id)}?properties=deal_currency_code`,
        });
        if (numericId(live.id) !== target.id) return invalid();
        await requireUsd(obj(live.properties), ctx);
      }
      const request = spec(w, (r) => outcomeRef(r, done));
      let row: Record<string, unknown>;
      try {
        row = await call(ctx, request, "write");
      } catch (e) {
        if (
          e instanceof CrmError &&
          e.kind === "duplicate" &&
          w.object === "contact" &&
          typeof w.properties.email === "string"
        ) {
          const holder = await maybe(
            ctx,
            `${recordPath("contact", w.properties.email)}?idProperty=email&properties=email`,
          );
          if (holder && obj(holder.properties).email === w.properties.email)
            throw new CrmError("duplicate", e.message, {
              status: e.status,
              existing: ref("contact", holder.id, ctx),
            });
        }
        throw e;
      }
      if (w.op === "associate" && w.ref) {
        const target = w.associate[0];
        if (!target || numericId(row.toObjectId) !== outcomeRef(target.to, done).id)
          return invalid();
        return { index: w.index, op: "associated", ref: outcomeRef(w.ref, done) };
      }
      if (w.op === "create" && !(w.object in bodyField)) {
        if (
          row.status !== "COMPLETE" ||
          (row.numErrors !== undefined && row.numErrors !== 0) ||
          (row.errors !== undefined && list(row.errors).length)
        )
          return invalid();
        const rows = list(row.results),
          item = rows[0];
        if (
          rows.length !== 1 ||
          !item ||
          typeof item.new !== "boolean" ||
          obj(item.properties)[MARKER] !== w.marker
        )
          return invalid();
        return {
          index: w.index,
          op: item.new ? "created" : "found",
          ref: ref(w.object, item.id, ctx),
        };
      }
      const result = ref(w.object, row.id, ctx);
      if (w.ref && result.id !== outcomeRef(w.ref, done).id) return invalid();
      return { index: w.index, op: w.op === "update" ? "updated" : "created", ref: result };
    },
    changes: (cursor, ctx) => changes(cursor, ctx, pageSize),
  };
}
