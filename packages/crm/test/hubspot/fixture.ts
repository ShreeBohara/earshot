import type { CrmObject, ExternalRef, FieldValue } from "@earshot/core";
import type { CrmContext, CrmSchema, CrmValue } from "../../src/adapter";
import type {
  ConformanceHarness,
  Fixture,
  FixtureEdit,
  HarnessAnswer,
} from "../../src/testing/harness";

const objects: Record<string, CrmObject> = {
  companies: "company",
  contacts: "contact",
  deals: "deal",
  notes: "note",
  tasks: "task",
  meetings: "meeting",
};
const types: Record<string, number> = {
  "contact-company": 279,
  "deal-company": 341,
  "note-contact": 202,
  "note-company": 190,
  "note-deal": 214,
  "task-contact": 204,
  "task-company": 192,
  "task-deal": 216,
  "meeting-contact": 200,
  "meeting-company": 188,
  "meeting-deal": 212,
};
const marker = "earshot_write_id";
const stages = [
  { stageId: "appointmentscheduled", pipelineId: "default", label: "Appointment scheduled" },
  { stageId: "qualifiedtobuy", pipelineId: "default", label: "Qualified to buy" },
];
export const fixtureSchema: CrmSchema = {
  stages,
  owners: [{ ownerId: "71", email: "rep@example.test", name: "Test Rep" }],
  associations: Object.entries(types).map(([pair, type]) => {
    const [from, to] = pair.split("-") as [CrmObject, CrmObject];
    return { from, to, type };
  }),
  properties: (["contact", "company", "deal"] as const).map((object) => ({
    object,
    name: marker,
    unique: true,
  })),
};
export const connection = {
  id: "00000000-0000-4000-8000-000000000001",
  accountId: "42",
  apiBase: "https://api.hubapi.com",
};
type Row = {
  ref: ExternalRef;
  properties: Record<string, CrmValue>;
  links: ExternalRef[];
  updated: number;
};
const key = (r: ExternalRef) => `${r.object}-${r.id}`;
const json = (body: unknown, status = 200) => Response.json(body, { status });
export class FakeHubSpot implements ConformanceHarness {
  readonly secret = crypto.randomUUID().replaceAll("-", "");
  readonly stageForm = "id";
  readonly refusedValue = { field: "email" as const, value: "invalid" };
  readonly rows = new Map<string, Row>();
  readonly calls: { method: string; pathname: string; body: unknown }[] = [];
  hideActivities = false;
  dropActivity = false;
  private seq = 0;
  private answer: HarnessAnswer | null = null;
  private add(object: CrmObject, properties: Record<string, CrmValue>, links: ExternalRef[] = []) {
    const ref = { object, id: String(++this.seq), url: null };
    const row = { ref, properties: { ...properties }, links, updated: Date.now() };
    this.rows.set(key(ref), row);
    return row;
  }
  async make(f: Fixture) {
    let p: Record<string, CrmValue>,
      seen: Record<string, FieldValue> = {};
    switch (f.object) {
      case "company":
        p = { name: f.name };
        break;
      case "contact":
        p = { firstname: f.name, jobtitle: f.title, email: f.email, phone: f.phone };
        seen = { title: f.title, email: f.email, phone: f.phone };
        break;
      case "deal":
        p = {
          dealname: f.name,
          dealstage: f.stage.stageId,
          amount: String(f.amount),
          closedate: f.closeDate,
          deal_currency_code: "USD",
        };
        seen = { stage: f.stage.stageId, amount: f.amount, closeDate: f.closeDate };
        break;
    }
    return { ref: this.add(f.object, p, "company" in f && f.company ? [f.company] : []).ref, seen };
  }
  read = async (r: ExternalRef) => this.rows.get(key(r)) ?? null;
  find = async (object: CrmObject, id: string) =>
    [...this.rows.values()].filter(
      (r) =>
        r.ref.object === object &&
        (r.properties[marker] === id ||
          Object.values(r.properties).some(
            (v) => typeof v === "string" && v.endsWith(`via Earshot · ref ${id}`),
          )),
    );
  associations = async (r: ExternalRef) => this.rows.get(key(r))?.links ?? [];
  async edit(ref: ExternalRef, e: FixtureEdit) {
    const row = this.rows.get(key(ref));
    if (!row) throw Error("fixture not found");
    const field = {
      name: "name",
      stage: "dealstage",
      amount: "amount",
      closeDate: "closedate",
      title: "jobtitle",
      phone: "phone",
      email: "email",
    }[e.field];
    row.properties[field] = e.field === "amount" ? String(e.value) : e.value;
    row.updated = Date.now();
    return { [e.field]: e.value };
  }
  async remove(r: ExternalRef) {
    this.rows.delete(key(r));
  }
  respond(answer: HarnessAnswer) {
    this.answer = answer;
  }
  refusedContext = () => ({ ...this.context(), fetch: async () => json({}, 401) });
  context(): CrmContext {
    return { connection, fetch: async (req) => this.fetch(req) };
  }
  private shape(row: Row) {
    return {
      id: row.ref.id,
      properties: {
        ...row.properties,
        [row.ref.object === "contact" ? "lastmodifieddate" : "hs_lastmodifieddate"]: new Date(
          row.updated,
        ).toISOString(),
      },
      updatedAt: new Date(row.updated).toISOString(),
    };
  }
  async fetch(req: Request): Promise<Response> {
    const u = new URL(req.url),
      segments = u.pathname.split("/").slice(1),
      s = segments;
    const b = (await req.json().catch(() => null)) as {
      properties?: Record<string, CrmValue>;
      inputs?: { id: string; idProperty: string; properties: Record<string, CrmValue> }[];
      associations?: { to: { id: string }; types: { associationTypeId: number }[] }[];
      filterGroups?: { filters: { operator: string; propertyName: string; value: string }[] }[];
      sorts?: { propertyName: string; direction: string }[];
      limit?: number;
    } | null;
    this.calls.push({ method: req.method, pathname: u.pathname, body: b });
    const answer = this.answer;
    this.answer = null;
    if (answer === "rate_limited") return json({}, 429);
    if (answer === "echo_credential") return json({ message: this.secret }, 500);
    if (u.pathname === "/account-info/2026-09/details")
      return json({ portalId: 42, companyCurrency: "USD" });
    if (s[0] !== "crm") return json({}, 404);
    if (s[1] === "pipelines")
      return json({
        results: [
          { id: "default", stages: stages.map((x) => ({ id: x.stageId, label: x.label })) },
        ],
      });
    if (s[1] === "owners")
      return json({
        results: [{ id: "71", email: "rep@example.test", firstName: "Test", lastName: "Rep" }],
      });
    if (s[1] === "properties") return json({ name: marker, type: "string", hasUniqueValue: true });
    if (s[1] === "associations") {
      const id = types[`${objects[s[3] ?? ""]}-${objects[s[4] ?? ""]}`];
      return json({
        results: id ? [{ category: "HUBSPOT_DEFINED", typeId: id, label: null }] : [],
      });
    }
    const object = objects[s[3] ?? ""];
    if (s[1] !== "objects" || s[2] !== "2026-09" || !object) return json({}, 404);
    let rows = [...this.rows.values()].filter((r) => r.ref.object === object);
    if (s[4] === "search") {
      for (const f of b?.filterGroups?.[0]?.filters ?? []) {
        const prop = (r: Row) => (f.propertyName === "hs_object_id" ? Number(r.ref.id) : r.updated);
        rows = rows.filter((r) =>
          f.operator === "GT"
            ? prop(r) > Number(f.value)
            : f.operator === "LTE"
              ? prop(r) <= Number(f.value)
              : prop(r) === Number(f.value),
        );
      }
      rows.sort((a, c) =>
        b?.sorts?.[0]?.propertyName === "hs_object_id"
          ? Number(a.ref.id) - Number(c.ref.id)
          : a.updated - c.updated,
      );
      return json({
        results: rows.slice(0, b?.limit ?? 10).map((r) => this.shape(r)),
        total: rows.length,
      });
    }
    const index = u.searchParams.get("idProperty"),
      id = decodeURIComponent(s[4] ?? "");
    const row = rows.find((r) => (index ? r.properties[index] === id : r.ref.id === id));
    if (s[5] === "associations") {
      if (!row) return json({}, 404);
      const other = objects[s[6] ?? ""];
      if (req.method === "GET") {
        const related = this.hideActivities
          ? []
          : [...this.rows.values()].filter(
              (r) => r.ref.object === other && r.links.some((l) => key(l) === key(row.ref)),
            );
        const at = Number(u.searchParams.get("after") ?? 0),
          limit = Number(u.searchParams.get("limit"));
        return json({
          results: related.slice(at, at + limit).map((r) => ({ toObjectId: Number(r.ref.id) })),
          ...(at + limit < related.length
            ? { paging: { next: { after: String(at + limit) } } }
            : {}),
        });
      }
      const target = other && this.rows.get(`${other}-${s[7]}`);
      if (!target) return json({}, 404);
      if (!row.links.some((l) => key(l) === key(target.ref))) row.links.push(target.ref);
      return json({ toObjectId: target.ref.id });
    }
    if (req.method === "GET") return row ? json(this.shape(row)) : json({}, 404);
    const input = b?.inputs?.[0],
      p = input?.properties ?? b?.properties ?? {};
    if (p.email === "invalid")
      return json(
        { category: "VALIDATION_ERROR", errors: [{ context: { propertyName: ["email"] } }] },
        400,
      );
    if (
      p.email &&
      rows.some(
        (r) => r.properties.email === p.email && r !== row && r.properties[marker] !== input?.id,
      )
    )
      return json({ category: "CONFLICT" }, 409);
    if (s[4] === "batch" && input?.idProperty === marker) {
      const existing = rows.find((r) => r.properties[marker] === input.id);
      const made = existing ?? this.add(object, p);
      return json({ status: "COMPLETE", results: [{ ...this.shape(made), new: !existing }] });
    }
    if (req.method === "PATCH") {
      if (!row) return json({}, 404);
      Object.assign(row.properties, p);
      row.updated = Date.now();
      return json(this.shape(row));
    }
    if (req.method === "POST" && !s[4]) {
      const links = (b?.associations ?? []).map(
        (a) => [...this.rows.values()].find((r) => r.ref.id === a.to.id)?.ref,
      );
      if (links.some((l) => !l)) return json({}, 404);
      const made = this.add(object, p, links as ExternalRef[]);
      if (this.dropActivity) throw new Error("lost acknowledgement");
      return json(this.shape(made), 201);
    }
    return json({}, 404);
  }
}
