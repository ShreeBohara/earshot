import type { CrmAssociationType, CrmContext, CrmProperty, CrmSchema, CrmStage } from "../adapter";
import { call, invalid, type Kind, kinds, list, MARK, obj, slug, str, uuid } from "./api";

const expected: Record<string, string> = {
  name: "text",
  job_title: "text",
  email_addresses: "email-address",
  phone_numbers: "phone-number",
  value: "currency",
  close_date: "date",
  stage: "status",
  owner: "actor-reference",
  [MARK]: "text",
};
export async function schema(ctx: CrmContext): Promise<CrmSchema> {
  const objects = list((await call(ctx, { method: "GET", path: "/v2/objects" })).data);
  const members = list((await call(ctx, { method: "GET", path: "/v2/workspace_members" })).data);
  const owners = members.map((m) => ({
    ownerId: uuid(obj(m.id).workspace_member_id),
    email: str(m.email_address),
    name: [m.first_name, m.last_name].filter(Boolean).join(" ") || null,
  }));
  const properties: CrmProperty[] = [],
    associations: CrmAssociationType[] = [],
    stages: CrmStage[] = [];
  const ids = new Map<Kind, string>();
  for (const k of kinds) {
    const o = objects.find((o) => o.api_slug === slug[k]);
    if (o) {
      const id = obj(o.id);
      if (id.workspace_id !== ctx.connection.accountId) return invalid();
      ids.set(k, uuid(id.object_id));
    }
  }
  for (const [k, id] of ids) {
    for (const from of ["note", "task"] as const) associations.push({ from, to: k, type: id });
    let end = false;
    for (let offset = 0; offset < 2000; offset += 100) {
      const attrs = list(
        (
          await call(ctx, {
            method: "GET",
            path: `/v2/objects/${slug[k]}/attributes?limit=100&offset=${offset}`,
          })
        ).data,
      );
      for (const a of attrs) {
        const name = str(a.api_slug);
        if (a.is_archived || a.is_writable !== true) continue;
        if (
          (name === "associated_company" && k === "deal") ||
          (name === "company" && k === "contact")
        ) {
          const allowed = obj(obj(a.config).record_reference).allowed_object_ids;
          if (
            a.type === "record-reference" &&
            !a.is_multiselect &&
            Array.isArray(allowed) &&
            allowed.some((v) => v === ids.get("company") || v === "companies")
          )
            associations.push({ from: k, to: "company", type: name });
        }
        if (a.type !== (k === "contact" && name === "name" ? "personal-name" : expected[name]))
          continue;
        if (name === "value" && obj(obj(a.config).currency).default_currency_code !== "USD")
          continue;
        if (name === MARK && a.is_multiselect !== false) continue;
        properties.push({ object: k, name, unique: a.is_unique === true });
      }
      if (attrs.length < 100) {
        end = true;
        break;
      }
    }
    if (!end) return invalid();
    if (k === "deal" && properties.some((p) => p.object === k && p.name === "stage")) {
      const statuses = list(
        (await call(ctx, { method: "GET", path: "/v2/objects/deals/attributes/stage/statuses" }))
          .data,
      );
      for (const s of statuses)
        if (!s.is_archived)
          stages.push({
            pipelineId: null,
            stageId: uuid(obj(s.id).status_id),
            label: str(s.title),
          });
    }
  }
  return { properties, owners, associations, stages };
}
