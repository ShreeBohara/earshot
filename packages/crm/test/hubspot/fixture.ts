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
/** The type that marks a record's primary company, which HubSpot sends beside the unlabeled one. */
const primary: Record<string, number> = { contact: 1, deal: 5 };
const marker = "earshot_write_id";
/** The properties each record type has here, the ones HubSpot answers when none are named first. */
const known: Record<string, { default: string[]; more: string[] }> = {
  company: { default: ["name", "domain"], more: [] },
  contact: { default: ["firstname", "lastname", "email"], more: ["jobtitle", "phone"] },
  deal: {
    default: ["dealname", "amount", "closedate", "pipeline", "dealstage"],
    more: ["deal_currency_code"],
  },
  note: { default: ["hs_note_body", "hs_timestamp"], more: [] },
  task: { default: ["hs_task_body", "hs_timestamp"], more: [] },
  meeting: { default: ["hs_meeting_body", "hs_timestamp"], more: [] },
};
const modified = (object: CrmObject) =>
  object === "contact" ? "lastmodifieddate" : "hs_lastmodifieddate";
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
  /** The records it is linked to; the first company among them is its primary one. */
  links: ExternalRef[];
  created: number;
  updated: number;
};
interface SearchBody {
  filterGroups?: { filters: { operator: string; propertyName: string; value: string }[] }[];
  sorts?: { propertyName: string; direction: string }[];
  properties?: string[];
  limit?: number;
  after?: string;
}
const key = (r: ExternalRef) => `${r.object}-${r.id}`;
const json = (body: unknown, status = 200) => Response.json(body, { status });
const refused = (message: string) =>
  json({ status: "error", category: "VALIDATION_ERROR", message }, 400);
/**
 * HubSpot in memory, as strict as its documentation where Earshot reads it:
 * - Search answers the named properties and never a record's associations, 200 records a page at
 *   most, and refuses a body over 3,000 characters, too many filters, or a page past 10,000.
 *   https://developers.hubspot.com/docs/api-reference/latest/crm/search-the-crm
 * - A record's companies come from the associations API, up to 1,000 records a call, the primary one
 *   with its own type. https://developers.hubspot.com/docs/api-reference/latest/crm/associations/associate-records/guide
 * - A link that changes leaves the record's modified date alone, as integrators report.
 */
export class FakeHubSpot implements ConformanceHarness {
  readonly secret = crypto.randomUUID().replaceAll("-", "");
  readonly stageForm = "id";
  readonly refusedValue = { field: "email" as const, value: "invalid" };
  readonly rows = new Map<string, Row>();
  readonly calls: { method: string; pathname: string; body: unknown }[] = [];
  hideActivities = false;
  dropActivity = false;
  /** How many of a record's companies one answer holds, before its own cursor. */
  linksPerPage = 100;
  /** No company of any record is marked primary, as when every link was made without a label. */
  noPrimary = false;
  private seq = 0;
  private answer: HarnessAnswer | null = null;
  private add(object: CrmObject, properties: Record<string, CrmValue>, links: ExternalRef[] = []) {
    const ref = { object, id: String(++this.seq), url: null };
    const now = Date.now();
    const row = { ref, properties: { ...properties }, links, created: now, updated: now };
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
  /** Links a record to these companies instead, the first as its primary, as a HubSpot user would. */
  link(ref: ExternalRef, ...companies: ExternalRef[]) {
    const row = this.rows.get(key(ref));
    if (!row) throw Error("fixture not found");
    row.links = [...row.links.filter((l) => l.object !== "company"), ...companies];
  }
  respond(answer: HarnessAnswer) {
    this.answer = answer;
  }
  refusedContext = () => ({ ...this.context(), fetch: async () => json({}, 401) });
  context(): CrmContext {
    return { connection, fetch: async (req) => this.fetch(req) };
  }
  /**
   * A record as HubSpot answers it: the properties asked for, or its type's default ones. A write is
   * answered with the properties it sent, which HubSpot does but doesn't document.
   */
  private shape(row: Row, asked?: readonly string[]) {
    const { object } = row.ref;
    const all: Record<string, CrmValue> = {
      ...row.properties,
      hs_object_id: row.ref.id,
      createdate: new Date(row.created).toISOString(),
      [modified(object)]: new Date(row.updated).toISOString(),
    };
    const has = this.properties(object);
    const names = asked?.length ? asked.filter((name) => has.has(name)) : known[object]?.default;
    return {
      id: row.ref.id,
      properties: Object.fromEntries(
        [...(names ?? []), "hs_object_id", "createdate", modified(object)].map((name) => [
          name,
          all[name] ?? null,
        ]),
      ),
      createdAt: new Date(row.created).toISOString(),
      updatedAt: new Date(row.updated).toISOString(),
      archived: false,
    };
  }
  private properties(object: CrmObject): Set<string> {
    const { default: usual = [], more = [] } = known[object] ?? {};
    return new Set([...usual, ...more, marker, "hs_object_id", "createdate", modified(object)]);
  }
  private search(object: CrmObject, b: SearchBody, characters: number): Response {
    const groups = b.filterGroups ?? [],
      filters = groups.flatMap((g) => g.filters),
      limit = b.limit ?? 10,
      from = Number(b.after ?? 0),
      has = this.properties(object);
    if (characters > 3000) return refused("The request body is over 3,000 characters");
    if (groups.length > 5 || groups.some((g) => g.filters.length > 6) || filters.length > 18)
      return refused("Too many filters");
    if (!Number.isInteger(limit) || limit < 0 || limit > 200) return refused("limit is over 200");
    if (from + limit > 10_000) return refused("Paging past 10,000 results");
    if ((b.sorts?.length ?? 0) > 1) return refused("Only one sort is supported");
    const names = [...filters, ...(b.sorts ?? [])].map((f) => f.propertyName);
    if (names.some((name) => !has.has(name))) return refused("There is no such property");
    const read = (r: Row, name: string) =>
      name === "hs_object_id"
        ? Number(r.ref.id)
        : name === modified(object)
          ? r.updated
          : name === "createdate"
            ? r.created
            : String(r.properties[name] ?? "").toLowerCase();
    const holds = (r: Row, f: (typeof filters)[number]) => {
      const left = read(r, f.propertyName);
      const right = typeof left === "number" ? Number(f.value) : f.value.toLowerCase();
      if (f.operator === "EQ") return left === right;
      if (f.operator === "GT") return left > right;
      if (f.operator === "GTE") return left >= right;
      if (f.operator === "LT") return left < right;
      if (f.operator === "LTE") return left <= right;
      throw Error(`the fake has no search operator ${f.operator}`);
    };
    const order = b.sorts?.[0]?.propertyName ?? "createdate";
    const found = [...this.rows.values()]
      .filter((r) => r.ref.object === object)
      .filter((r) => !groups.length || groups.some((g) => g.filters.every((f) => holds(r, f))))
      .sort((a, c) =>
        read(a, order) < read(c, order) ? -1 : read(a, order) > read(c, order) ? 1 : 0,
      );
    const page = found.slice(from, from + limit);
    return json({
      total: found.length,
      results: page.map((r) => this.shape(r, b.properties)),
      ...(from + limit < found.length ? { paging: { next: { after: String(from + limit) } } } : {}),
    });
  }
  /** `POST /crm/associations/2026-09/{from}/companies/batch/read`. */
  private companies(object: CrmObject, inputs: { id: string; after?: string }[]): Response {
    if (inputs.length > 1000) return refused("Over 1,000 inputs");
    const results: unknown[] = [],
      errors: unknown[] = [];
    for (const { id, after } of inputs) {
      const row = this.rows.get(`${object}-${id}`);
      const all = (row?.links ?? []).filter((l) => l.object === "company");
      if (!all.length) {
        errors.push({
          status: "error",
          category: "OBJECT_NOT_FOUND",
          ...(row
            ? {
                subCategory: "crm.associations.NO_ASSOCIATIONS_FOUND",
                message: `No company is associated with ${object} ${id}.`,
              }
            : { message: `${object} ${id} was not found.` }),
          context: { fromObjectId: [id], fromObjectType: [object], toObjectType: ["company"] },
        });
        continue;
      }
      const from = Number(after ?? 0),
        to = from + this.linksPerPage;
      results.push({
        from: { id },
        to: all.slice(from, to).map((company, i) => ({
          toObjectId: Number(company.id),
          associationTypes: [
            {
              category: "HUBSPOT_DEFINED",
              typeId: types[`${object}-company`],
              label: null,
            },
            ...(from + i === 0 && !this.noPrimary
              ? [{ category: "HUBSPOT_DEFINED", typeId: primary[object], label: "Primary" }]
              : []),
          ],
        })),
        ...(to < all.length ? { paging: { next: { after: String(to) } } } : {}),
      });
    }
    const status = { status: "COMPLETE", results };
    return errors.length
      ? json({ ...status, numErrors: errors.length, errors }, 207)
      : json(status);
  }
  async fetch(req: Request): Promise<Response> {
    const u = new URL(req.url),
      segments = u.pathname.split("/").slice(1),
      s = segments;
    const text = await req.text();
    const b = (text ? JSON.parse(text) : null) as {
      properties?: Record<string, CrmValue>;
      inputs?: {
        id: string;
        after?: string;
        idProperty: string;
        properties: Record<string, CrmValue>;
      }[];
      associations?: { to: { id: string }; types: { associationTypeId: number }[] }[];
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
    if (s[1] === "associations" && s[5] === "batch") {
      const from = objects[s[3] ?? ""];
      return from && s[4] === "companies" && s[6] === "read"
        ? this.companies(from, b?.inputs ?? [])
        : json({}, 404);
    }
    if (s[1] === "associations") {
      const id = types[`${objects[s[3] ?? ""]}-${objects[s[4] ?? ""]}`];
      return json({
        results: id ? [{ category: "HUBSPOT_DEFINED", typeId: id, label: null }] : [],
      });
    }
    const object = objects[s[3] ?? ""];
    if (s[1] !== "objects" || s[2] !== "2026-09" || !object) return json({}, 404);
    const rows = [...this.rows.values()].filter((r) => r.ref.object === object);
    if (s[4] === "search") return this.search(object, (b ?? {}) as SearchBody, text.length);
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
    if (req.method === "GET")
      return row
        ? json(this.shape(row, u.searchParams.get("properties")?.split(",")))
        : json({}, 404);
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
      const answer = { ...this.shape(made, Object.keys(p)), new: !existing };
      return json({ status: "COMPLETE", results: [answer] });
    }
    if (req.method === "PATCH") {
      if (!row) return json({}, 404);
      Object.assign(row.properties, p);
      row.updated = Date.now();
      return json(this.shape(row, Object.keys(p)));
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
