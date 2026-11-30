import type { ExternalRef } from "@earshot/core";
import type {
  CrmAdapter,
  CrmContext,
  CrmValue,
  PlannedWrite,
  WriteOutcome,
  WriteRef,
} from "../adapter";
import { CrmError } from "../errors";
import { activityLine } from "../plan/line";
import { outcomeRef, previewOf, previewRef, type RequestSpec } from "../render";
import {
  call,
  invalid,
  type Kind,
  list,
  lookup,
  MARK,
  obj,
  one,
  path,
  pin,
  ref,
  slug,
  uuid,
} from "./api";
import { changes } from "./changes";
import { capabilities, plan } from "./plan";
import { schema } from "./schema";
import { read } from "./values";

function spec(w: PlannedWrite, resolve: (r: WriteRef) => ExternalRef): RequestSpec {
  const link = w.associate[0],
    to = link ? resolve(link.to) : null;
  if (w.associate.length > 1) return invalid();
  if (w.object === "note" || w.object === "task") {
    if (!to || !(to.object in slug)) return invalid();
    const target = slug[to.object as Kind];
    const association: Record<string, CrmValue> =
      w.object === "note"
        ? { parent_object: target, parent_record_id: to.id }
        : { linked_records: [{ target_object: target, target_record_id: to.id }] };
    return {
      method: "POST",
      path: w.object === "note" ? "/v2/notes" : "/v2/tasks",
      body: { data: { ...w.properties, ...association } },
    };
  }
  const k = w.object as Kind,
    values = { ...w.properties };
  if (to && link) {
    if (to.object !== "company" || link.type !== (k === "deal" ? "associated_company" : "company"))
      return invalid();
    values[String(link.type)] = [{ target_object: "companies", target_record_id: to.id }];
  }
  return {
    method: "PUT",
    path: w.ref ? path(k, resolve(w.ref).id) : `${path(k)}?matching_attribute=${MARK}`,
    body: { data: { values } },
  };
}
function activityMatches(
  w: PlannedWrite,
  row: Record<string, unknown>,
  target: ExternalRef,
): boolean {
  const type = w.associate[0]?.type,
    kind = slug[target.object as Kind];
  const linked =
    w.object === "note"
      ? row.parent_record_id === target.id &&
        (row.parent_object === kind || row.parent_object === type)
      : list(row.linked_records).some(
          (r) =>
            (r.target_object_id === type || r.target_object_id === kind) &&
            r.target_record_id === target.id,
        );
  const body = row.content_plaintext;
  return (
    linked &&
    typeof body === "string" &&
    body.trimEnd().split("\n").at(-1) === activityLine(w.marker)
  );
}
async function reconcile(
  w: PlannedWrite,
  done: readonly WriteOutcome[],
  ctx: CrmContext,
): Promise<WriteOutcome | null> {
  if (w.op !== "create") return null;
  const found = (r: Record<string, unknown>): WriteOutcome => ({
    index: w.index,
    op: "found",
    ref: ref(w.object, r, ctx),
  });
  if (w.object !== "note" && w.object !== "task") {
    const row = await lookup(ctx, w.object as Kind, MARK, w.marker);
    if (row && (read(row, MARK) !== w.marker || !recordLinks(w, row, done))) return invalid();
    return row ? found(row) : null;
  }
  const link = w.associate[0];
  if (!link) return invalid();
  const target = outcomeRef(link.to, done),
    prefix = w.object === "note" ? "parent" : "linked";
  const pageSize = w.object === "note" ? 50 : 100;
  for (let offset = 0; offset < 1000; offset += pageSize) {
    const params = new URLSearchParams({
      [`${prefix}_object`]: slug[target.object as Kind],
      [`${prefix}_record_id`]: target.id,
      limit: String(pageSize),
      offset: String(offset),
    });
    const rows = list(
      (await call(ctx, { method: "GET", path: `/v2/${w.object}s?${params}` })).data,
    );
    for (const r of rows) if (activityMatches(w, r, target)) return found(r);
    if (rows.length < pageSize) return null;
  }
  throw new CrmError("unsupported", "Attio activity reconciliation exceeded its page budget");
}
export function attioAdapter(options: { pageSize?: number } = {}): CrmAdapter {
  const size = options.pageSize ?? 100;
  if (!Number.isInteger(size) || size < 1 || size > 100)
    throw new RangeError("Attio page size must be between 1 and 100");
  return {
    provider: "attio",
    capabilities,
    plan,
    schema,
    reconcile,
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
      const info = await call(ctx, { method: "GET", path: "/v2/self" });
      if (info.active !== true) throw new CrmError("auth", "Attio refused the credential");
      return {
        accountId: uuid(info.workspace_id),
        accountName: typeof info.workspace_name === "string" ? info.workspace_name : null,
        actor:
          info.token_level === "user" && info.authorized_by_workspace_member_id
            ? { id: uuid(info.authorized_by_workspace_member_id), name: null, email: null }
            : null,
        scopes: typeof info.scope === "string" ? info.scope.split(/\s+/).filter(Boolean) : [],
      };
    },
    async get(target, fields, ctx) {
      const row = await one(ctx, target.object as Kind, target.id);
      return row
        ? {
            ref: ref(target.object, row, ctx),
            values: Object.fromEntries(fields.map((f) => [f, read(row, f)])),
          }
        : null;
    },
    async execute(w, done, ctx) {
      const found = await reconcile(w, done, ctx);
      if (found) return found;
      if (w.op === "update" && w.ref) {
        const target = outcomeRef(w.ref, done);
        const row = await one(ctx, target.object as Kind, target.id);
        if (!row) throw new CrmError("not_found", "Attio no longer has the target");
        for (const f of Object.keys(w.properties)) read(row, f);
      }
      const addresses = w.properties.email_addresses;
      const email =
        Array.isArray(addresses) && addresses.length ? obj(addresses[0]).email_address : null;
      if (
        addresses !== undefined &&
        (typeof email !== "string" || email.indexOf("@") <= 0 || email.endsWith("@"))
      )
        throw new CrmError("validation", "Attio needs an email address", { field: "email" });
      if (w.object === "contact" || w.object === "deal" || w.object === "company") {
        if (w.op === "create") {
          const attr = obj(
            (
              await call(ctx, {
                method: "GET",
                path: `/v2/objects/${slug[w.object]}/attributes/${MARK}`,
              })
            ).data,
          );
          if (
            attr.api_slug !== MARK ||
            attr.type !== "text" ||
            attr.is_unique !== true ||
            attr.is_multiselect !== false ||
            attr.is_writable !== true ||
            attr.is_archived !== false
          )
            throw new CrmError(
              "unsupported",
              "Attio requires a writable unique Earshot marker attribute",
            );
        }
        if (w.object === "deal" && w.properties.value !== undefined) {
          const attr = obj(
            (await call(ctx, { method: "GET", path: "/v2/objects/deals/attributes/value" })).data,
          );
          if (
            attr.api_slug !== "value" ||
            attr.type !== "currency" ||
            attr.is_writable !== true ||
            attr.is_archived !== false ||
            obj(obj(attr.config).currency).default_currency_code !== "USD"
          )
            throw new CrmError("unsupported", "Attio deal value must use USD", { field: "amount" });
        }
      }
      // The first upsert may have no prior record whose workspace can be checked.
      // Bind the token to this connection before every remote mutation.
      const identity = await call(ctx, { method: "GET", path: "/v2/self" });
      if (identity.active !== true) throw new CrmError("auth", "Attio refused the credential");
      if (uuid(identity.workspace_id) !== ctx.connection.accountId)
        throw new CrmError("forbidden", "Attio credential belongs to another workspace");
      let row: Record<string, unknown>;
      try {
        row = obj(
          (
            await call(
              ctx,
              spec(w, (r) => outcomeRef(r, done)),
              "write",
            )
          ).data,
        );
      } catch (e) {
        if (
          e instanceof CrmError &&
          e.kind === "duplicate" &&
          w.object === "contact" &&
          typeof email === "string"
        ) {
          const holder = await lookup(ctx, "contact", "email_addresses", email);
          if (holder && currentEmail(holder, email))
            throw new CrmError("duplicate", e.message, {
              status: e.status,
              existing: ref("contact", holder, ctx),
            });
        }
        if (
          e instanceof CrmError &&
          e.kind === "validation" &&
          w.op === "update" &&
          Object.keys(w.properties).length === 1
        ) {
          const field = (
            {
              job_title: "title",
              email_addresses: "email",
              phone_numbers: "phone",
              value: "amount",
              stage: "stage",
              close_date: "closeDate",
            } as Record<string, string>
          )[Object.keys(w.properties)[0] ?? ""];
          throw new CrmError("validation", e.message, { status: e.status, field, code: e.code });
        }
        throw e;
      }
      const result = ref(w.object, row, ctx);
      if (w.op === "create" && (w.object === "note" || w.object === "task")) {
        const l = w.associate[0];
        if (!l || !activityMatches(w, row, outcomeRef(l.to, done))) return invalid();
      } else if (w.op === "create" && (read(row, MARK) !== w.marker || !recordLinks(w, row, done)))
        return invalid();
      if (w.ref && result.id !== outcomeRef(w.ref, done).id) return invalid();
      return { index: w.index, op: w.op === "create" ? "created" : "updated", ref: result };
    },
    changes: (cursor, ctx) => changes(cursor, ctx, size),
  };
}
function currentEmail(row: Record<string, unknown>, email: string): boolean {
  return list(obj(row.values).email_addresses).some(
    (v) => v.active_until == null && v.email_address === email,
  );
}

function recordLinks(
  w: PlannedWrite,
  row: Record<string, unknown>,
  done: readonly WriteOutcome[],
): boolean {
  return w.associate.every((l) => {
    const to = outcomeRef(l.to, done);
    return list(obj(row.values)[String(l.type)]).some(
      (a) =>
        a.active_until == null &&
        a.target_object === slug[to.object as Kind] &&
        a.target_record_id === to.id,
    );
  });
}
