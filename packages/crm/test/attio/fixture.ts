import type { CrmObject, ExternalRef, FieldValue } from "@earshot/core";
import type { CrmContext, CrmSchema, CrmValue } from "../../src/adapter";
import type {
  ConformanceHarness,
  Fixture,
  FixtureEdit,
  HarnessAnswer,
} from "../../src/testing/harness";
export const id = (n: number) => `11223344-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const connection = { id: id(1), accountId: id(2), apiBase: "https://api.attio.com" };
const objects = { companies: "company", people: "contact", deals: "deal" } as const;
type Slug = keyof typeof objects;
const objectId = { companies: id(3), people: id(4), deals: id(5) };
const marker = "earshot_write_id",
  owner = id(6);
const stageIds = [id(7), id(8)];
const fields: Record<Slug, Record<string, string>> = {
  companies: { name: "text", earshot_write_id: "text" },
  people: {
    name: "personal-name",
    email_addresses: "email-address",
    job_title: "text",
    phone_numbers: "phone-number",
    company: "record-reference",
    earshot_write_id: "text",
  },
  deals: {
    name: "text",
    stage: "status",
    close_date: "date",
    value: "currency",
    owner: "actor-reference",
    associated_company: "record-reference",
    earshot_write_id: "text",
  },
};
export const fixtureSchema: CrmSchema = {
  stages: stageIds.map((stageId, i) => ({ stageId, pipelineId: null, label: i ? "Won" : "Lead" })),
  owners: [{ ownerId: owner, email: "rep@example.test", name: "Example Rep" }],
  associations: [],
  properties: [],
};
const props = (Object.keys(fields) as Slug[]).flatMap((k) =>
  Object.keys(fields[k]).map((name) => ({ object: objects[k], name, unique: name === marker })),
);
export const goldenSchema: CrmSchema = {
  ...fixtureSchema,
  properties: props,
  associations: [
    { from: "deal", to: "company", type: "associated_company" },
    { from: "contact", to: "company", type: "company" },
    ...(Object.keys(objectId) as Slug[]).flatMap((k) =>
      (["note", "task"] as const).map((from) => ({ from, to: objects[k], type: objectId[k] })),
    ),
  ],
};
type Row = {
  ref: ExternalRef;
  properties: Record<string, CrmValue>;
  links: ExternalRef[];
  created: string;
  updated: string;
};
type Data = Record<string, CrmValue>;
function emailValues(v: CrmValue | undefined): string[] {
  return Array.isArray(v)
    ? v.map((e) => (typeof e === "string" ? e : String(map(e).email_address)))
    : [];
}
function map(value: CrmValue | undefined): Data {
  return value as Data;
}
const json = (v: unknown, status = 200) => Response.json(v, { status });
/** The attribute that holds a record's company, which its value names by object and record id. */
const companyAttribute: Partial<Record<CrmObject, string>> = {
  contact: "company",
  deal: "associated_company",
};
const reference = (company: ExternalRef): Data => ({
  target_object: "companies",
  target_record_id: company.id,
});
/**
 * Attio in memory. A record's company is a value of the record, as a record reference:
 * https://docs.attio.com/rest-api/attribute-types/attribute-types-record-reference
 */
export class FakeAttio implements ConformanceHarness {
  readonly stageForm = "id";
  readonly secret = "7e11ad4398b2b1c7bfe421a99d";
  readonly rows = new Map<string, Row>();
  readonly calls: { method: string; path: string; body: unknown }[] = [];
  hide = false;
  drop = false;
  private seq = 100;
  private next: HarnessAnswer | null = null;
  readonly refusedValue = { field: "email" as const, value: "invalid" };
  private add(k: CrmObject, p: Data, links: ExternalRef[] = []) {
    const now = new Date().toISOString(),
      ref = { object: k, id: id(++this.seq), url: null };
    const row = { ref, properties: { ...p }, links: [...links], created: now, updated: now };
    this.rows.set(ref.id, row);
    return row;
  }
  seedNote(parent: ExternalRef) {
    this.add(
      "note",
      { parent_record_id: parent.id, parent_object: "companies", content: "Earlier activity" },
      [parent],
    );
  }
  readonly activityReads: { kind: string; offset: number; limit: number }[] = [];
  async make(f: Fixture) {
    let p: Data,
      seen: Record<string, FieldValue> = {};
    switch (f.object) {
      case "company":
        p = { name: f.name };
        break;
      case "contact":
        p = {
          name: [{ first_name: f.name, last_name: "", full_name: f.name }],
          job_title: f.title,
          email_addresses: [f.email],
          phone_numbers: [f.phone],
        };
        seen = { title: f.title, email: f.email, phone: f.phone };
        break;
      case "deal":
        p = { name: f.name, value: f.amount, stage: f.stage.stageId, close_date: f.closeDate };
        seen = { amount: f.amount, stage: f.stage.stageId, closeDate: f.closeDate };
        break;
    }
    const { ref } = this.add(f.object, p);
    if ("company" in f && f.company) this.link(ref, f.company);
    return { ref, seen };
  }
  /** Links a person or a deal to these companies instead, as an Attio user would. */
  link(ref: ExternalRef, ...companies: ExternalRef[]) {
    const r = this.rows.get(ref.id),
      attribute = companyAttribute[ref.object];
    if (!r || !attribute) throw Error("fixture missing");
    r.links = companies;
    r.properties[attribute] = companies.map(reference);
    r.updated = new Date().toISOString();
  }
  async edit(ref: ExternalRef, e: FixtureEdit) {
    const r = this.rows.get(ref.id);
    if (!r) throw Error("fixture missing");
    const f = {
      name: "name",
      email: "email_addresses",
      phone: "phone_numbers",
      stage: "stage",
      closeDate: "close_date",
      amount: "value",
      title: "job_title",
    }[e.field];
    r.properties[f] = f === "phone_numbers" || f === "email_addresses" ? [e.value] : e.value;
    r.updated = new Date().toISOString();
    return { [e.field]: e.value };
  }
  read = async (ref: ExternalRef) => this.rows.get(ref.id) ?? null;
  associations = async (ref: ExternalRef) => this.rows.get(ref.id)?.links ?? [];
  find = async (k: CrmObject, m: string) =>
    [...this.rows.values()].filter(
      (r) =>
        r.ref.object === k &&
        (r.properties[marker] === m ||
          String(r.properties.content ?? "").endsWith(`via Earshot · ref ${m}`)),
    );
  async remove(ref: ExternalRef) {
    this.rows.delete(ref.id);
  }
  respond(a: HarnessAnswer) {
    this.next = a;
  }
  /**
   * What the token may do, as Attio tells: https://docs.attio.com/rest-api/endpoint-reference/meta/identify
   * These are the permissions Earshot asks for (docs/adr/0051).
   */
  scope =
    "record_permission:read-write object_configuration:read user_management:read note:read-write task:read-write";
  refusedContext = () => ({ ...this.context(), fetch: async () => json({ active: false }) });
  context(): CrmContext {
    return { connection, fetch: async (req) => this.fetch(req) };
  }
  private shape(r: Row): Record<string, unknown> {
    const k = r.ref.object,
      p = r.properties,
      base = { workspace_id: connection.accountId };
    if (k === "note")
      return { id: { ...base, note_id: r.ref.id }, ...p, content_plaintext: p.content };
    if (k === "task")
      return {
        id: { ...base, task_id: r.ref.id },
        ...p,
        content_plaintext: p.content,
        linked_records: (p.linked_records as Data[]).map((a) => ({
          target_object_id: a.target_object,
          target_record_id: a.target_record_id,
        })),
      };
    const s = (Object.keys(objects) as Slug[]).find((s) => objects[s] === k);
    if (!s) throw Error("invalid fixture object");
    const values = Object.fromEntries(
      Object.entries(fields[s]).map(([field, attribute_type]) => [
        field,
        [p[field] ?? []].flat().map((v) => {
          const base = { active_from: r.updated, active_until: null, attribute_type };
          if (field === "stage") return { ...base, status: { id: { status_id: v } } };
          if (field === "email_addresses")
            return { ...base, email_address: typeof v === "string" ? v : map(v).email_address };
          if (field === "phone_numbers")
            return {
              ...base,
              normalized_phone_number: typeof v === "string" ? v : map(v).original_phone_number,
            };
          if (field === "value") return { ...base, currency_code: "USD", currency_value: v };
          if (typeof v === "object") return { ...base, ...map(v) };
          return { ...base, value: v };
        }),
      ]),
    );
    return {
      id: { ...base, object_id: objectId[s], record_id: r.ref.id },
      web_url: null,
      created_at: r.created,
      values,
    };
  }
  async fetch(req: Request): Promise<Response> {
    const u = new URL(req.url),
      s = u.pathname.split("/").slice(2);
    const b = (await req.json().catch(() => ({}))) as {
      data?: Data;
      offset?: number;
      limit?: number;
      filter?: Record<string, string>;
    };
    this.calls.push({ method: req.method, path: u.pathname, body: b });
    const error = this.next;
    this.next = null;
    if (error === "rate_limited") return json({}, 429);
    if (error === "echo_credential") return json({ message: this.secret }, 500);
    if (u.pathname === "/v2/self")
      return json({
        active: true,
        scope: this.scope,
        workspace_id: connection.accountId,
        workspace_name: "Example",
        token_level: "workspace",
        authorized_by_workspace_member_id: owner,
      });
    if (s[0] === "workspace_members")
      return json({
        data: [
          {
            id: { workspace_id: connection.accountId, workspace_member_id: owner },
            email_address: "rep@example.test",
            first_name: "Example",
            last_name: "Rep",
          },
        ],
      });
    if (s[0] === "objects" && s.length === 1)
      return json({
        data: (Object.keys(objects) as Slug[]).map((k) => ({
          api_slug: k,
          id: { workspace_id: connection.accountId, object_id: objectId[k] },
        })),
      });
    const k = s[1] as Slug;
    if (s[2] === "attributes") {
      if (s[4] === "statuses")
        return json({
          data: fixtureSchema.stages.map((stage) => ({
            id: { status_id: stage.stageId },
            title: stage.label,
            is_archived: false,
          })),
        });
      const attrs = Object.entries(fields[k]).map(([api_slug, type]) => ({
        api_slug,
        type,
        is_writable: true,
        is_archived: false,
        is_unique: api_slug === marker,
        is_multiselect: ["email_addresses", "phone_numbers"].includes(api_slug),
        config: {
          currency: { default_currency_code: "USD" },
          record_reference: { allowed_object_ids: [objectId.companies] },
        },
      }));
      return json({
        data: s[3]
          ? attrs.find((a) => a.api_slug === s[3])
          : attrs.slice(Number(u.searchParams.get("offset"))),
      });
    }
    if (s[0] === "notes" || s[0] === "tasks") {
      const kind = s[0] === "notes" ? "note" : "task",
        prefix = kind === "note" ? "parent" : "linked";
      if (req.method === "GET") {
        const rows = this.hide
          ? []
          : [...this.rows.values()].filter(
              (r) =>
                r.ref.object === kind &&
                r.links.some((l) => l.id === u.searchParams.get(`${prefix}_record_id`)),
            );
        const offset = Number(u.searchParams.get("offset")),
          limit = Number(u.searchParams.get("limit"));
        this.activityReads.push({ kind, offset, limit });
        if (kind === "note" && limit > 50) return json({ code: "validation_type" }, 400);
        return json({
          data: rows
            .slice(offset, offset + Number(u.searchParams.get("limit")))
            .map((r) => this.shape(r)),
        });
      }
      const p = b.data ?? {},
        linked = (p.linked_records as Data[] | undefined)?.[0];
      const target = this.rows.get(
        String(kind === "note" ? p.parent_record_id : linked?.target_record_id),
      );
      if (!target) return json({}, 404);
      const row = this.add(kind, p, [target.ref]);
      if (this.drop) throw Error("lost receipt");
      return json({ data: this.shape(row) });
    }
    if (s[2] !== "records" || !objects[k]) return json({}, 404);
    let rows = [...this.rows.values()].filter((r) => r.ref.object === objects[k]);
    if (s[3] === "query") {
      if (b.filter) {
        const [f, v] = Object.entries(b.filter)[0] ?? [];
        if (f)
          rows = rows.filter((r) => {
            const a = r.properties[f];
            return f === "email_addresses"
              ? emailValues(a).includes(String(v))
              : Array.isArray(a)
                ? a.includes(v)
                : a === v;
          });
      }
      const off = b.offset ?? 0;
      return json({ data: rows.slice(off, off + (b.limit ?? 100)).map((r) => this.shape(r)) });
    }
    const p = map(b.data?.values) ?? {},
      isUpsert = !s[3];
    const existing = isUpsert
      ? rows.find((r) => r.properties[marker] === p[marker])
      : this.rows.get(s[3] ?? "");
    if (req.method === "GET")
      return existing ? json({ data: this.shape(existing) }) : json({}, 404);
    if (!isUpsert && !existing) return json({}, 404);
    const emails = emailValues(p.email_addresses);
    if (emails?.includes("invalid")) return json({ code: "validation_error" }, 400);
    if (
      emails &&
      rows.some(
        (r) =>
          r !== existing && emailValues(r.properties.email_addresses).includes(emails[0] ?? ""),
      )
    )
      return json({ code: "uniqueness_conflict" }, 409);
    const row = existing ?? this.add(objects[k], p);
    Object.assign(row.properties, p);
    row.updated = new Date().toISOString();
    const link = (p.company ?? p.associated_company) as Data[] | undefined;
    if (link) {
      const target = this.rows.get(String(link[0]?.target_record_id));
      if (!target) return json({}, 404);
      row.links = [target.ref];
    }
    return json({ data: this.shape(row) });
  }
}
