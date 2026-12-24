import type { FieldValue } from "@earshot/core";
import type { ChangePage, CrmChange, CrmContext } from "../adapter";
import { CrmError } from "../errors";
import {
  after,
  call,
  invalid,
  list,
  numericId,
  obj,
  plural,
  type RecordKind,
  ROOT,
  records,
  ref,
  value,
} from "./api";
import { accountPath } from "./schema";

const columns = {
  company: ["name", "domain"],
  contact: ["firstname", "lastname", "email", "jobtitle", "phone"],
  deal: ["dealname", "amount", "dealstage", "closedate", "deal_currency_code"],
} as const;
const modified = (kind: RecordKind) =>
  kind === "contact" ? "lastmodifieddate" : "hs_lastmodifieddate";
const overlapMs = 5 * 60_000;
/**
 * The cursor's version. Version 1 read contacts and deals without their company (docs/adr/0080). A
 * cursor of any other version starts over: every record is read once more.
 */
const VERSION = 2;
type Position = { until: number; at: number; kind: number; id: string };
function start(cursor: string | null): Position {
  const now = Date.now();
  const beginning = { until: now, at: 0, kind: 0, id: "0" };
  if (cursor === null) return beginning;
  let raw: unknown;
  try {
    raw = JSON.parse(cursor);
  } catch {
    return invalid();
  }
  const p = obj(raw);
  if (p.v !== VERSION) return beginning;
  if (!Number.isSafeInteger(p.until) || Number(p.until) < 0) return invalid();
  if (p.finished === true)
    return {
      until: Math.max(now, Number(p.until)),
      at: Math.max(0, Number(p.until) - overlapMs),
      kind: 0,
      id: "0",
    };
  if (
    !Number.isSafeInteger(p.at) ||
    Number(p.at) < 0 ||
    Number(p.at) > Number(p.until) ||
    !Number.isInteger(p.kind) ||
    Number(p.kind) < 0 ||
    Number(p.kind) > 2 ||
    typeof p.id !== "string" ||
    !/^\d+$/.test(p.id)
  )
    return invalid();
  return { until: Number(p.until), at: Number(p.at), kind: Number(p.kind), id: p.id };
}
interface Filter {
  propertyName: string;
  operator: string;
  value: string;
}
async function search(
  kind: RecordKind,
  filters: Filter[],
  order: string,
  limit: number,
  ctx: CrmContext,
) {
  const result = await call(
    ctx,
    {
      method: "POST",
      path: `${ROOT}/${plural[kind]}/search`,
      body: {
        filterGroups: [{ filters: filters.map((f) => ({ ...f })) }],
        sorts: [{ propertyName: order, direction: "ASCENDING" }],
        limit,
        properties: [...columns[kind], modified(kind)],
      },
    },
    "search",
  );
  return list(result.results);
}
function timestamp(kind: RecordKind, row: Record<string, unknown>): number {
  const raw = obj(row.properties)[modified(kind)];
  if (typeof raw !== "string") return invalid();
  const time = Date.parse(raw);
  return Number.isSafeInteger(time) ? time : invalid();
}
function changed(
  kind: RecordKind,
  row: Record<string, unknown>,
  ctx: CrmContext,
  defaultCurrency: unknown,
): CrmChange {
  const p = obj(row.properties);
  const name =
    kind === "company"
      ? p.name
      : kind === "deal"
        ? p.dealname
        : [p.firstname, p.lastname].filter(Boolean).join(" ");
  const values: Record<string, FieldValue> = {};
  if (kind === "contact") {
    values.title = value("jobtitle", p.jobtitle);
    values.email = value("email", p.email);
    values.phone = value("phone", p.phone);
  }
  if (kind === "deal") {
    values.stage = value("dealstage", p.dealstage);
    const currency = p.deal_currency_code || defaultCurrency;
    values.amount = currency === "USD" ? value("amount", p.amount) : null;
    values.closeDate = value("closedate", p.closedate);
    values.currency = value("deal_currency_code", currency);
  }
  if (kind === "company") values.domain = value("domain", p.domain);
  return {
    kind: "changed",
    ref: ref(kind, row.id, ctx),
    name: typeof name === "string" ? name : null,
    at: new Date(timestamp(kind, row)).toISOString(),
    values,
  };
}

/** The association types HubSpot gives a record's primary company, by where they start. */
const primaryCompany = { contact: 1, deal: 5 } as const;
/** How many answers a page's links may take: a record with many companies gives them in several. */
const linkPages = 10;

/**
 * The company each of these records belongs to, or null where HubSpot says it has none. A record
 * whose company it couldn't read is left out. Search never answers a record's associations, so a page
 * of records asks for theirs together, up to 1,000 a call:
 * https://developers.hubspot.com/docs/api-reference/latest/crm/associations/associate-records/guide
 *
 * HubSpot marks one company of a record as its primary one, and that is the one. Where a record has
 * companies and none is marked, the lowest id is, so that every read gives the same answer.
 */
async function companiesOf(
  kind: keyof typeof primaryCompany,
  ids: readonly string[],
  ctx: CrmContext,
): Promise<Map<string, string | null>> {
  const links = new Map<string, { company: string; primary: boolean } | null>();
  const asked = new Set(ids);
  let inputs: { id: string; after?: string }[] = ids.map((id) => ({ id }));
  for (let page = 0; inputs.length > 0 && page < linkPages; page++) {
    const answer = await call(ctx, {
      method: "POST",
      path: `/crm/associations/2026-09/${plural[kind]}/${plural.company}/batch/read`,
      body: { inputs },
    });
    if (answer.status !== "COMPLETE") return invalid();
    const rest: typeof inputs = [];
    for (const row of list(answer.results)) {
      const id = numericId(obj(row.from).id);
      if (!asked.has(id)) return invalid();
      const found = list(row.to);
      if (found.length === 0 && !links.has(id)) links.set(id, null);
      for (const to of found) {
        const company = numericId(to.toObjectId);
        const primary = list(to.associationTypes).some(
          (type) => type.category === "HUBSPOT_DEFINED" && type.typeId === primaryCompany[kind],
        );
        const best = links.get(id);
        if (!best || (primary === best.primary ? byId(company, best.company) < 0 : primary))
          links.set(id, { company, primary });
      }
      const next = after(row);
      if (next !== null && !links.get(id)?.primary) rest.push({ id, after: next });
    }
    // A record without a company comes back as an error, in a 207. Any other error, such as for a
    // record that was deleted since the search, says nothing about its company.
    for (const error of answer.errors == null ? [] : list(answer.errors)) {
      if (error.subCategory !== "crm.associations.NO_ASSOCIATIONS_FOUND") continue;
      const named = error.context == null ? null : obj(error.context).fromObjectId;
      for (const id of Array.isArray(named) ? named.map(String) : [])
        if (asked.has(id) && !links.has(id)) links.set(id, null);
    }
    inputs = rest;
  }
  return new Map([...links].map(([id, link]) => [id, link?.company ?? null]));
}

/** The page's contacts and deals, each with the company it belongs to. */
async function linked(changes: readonly CrmChange[], ctx: CrmContext): Promise<CrmChange[]> {
  const companies = new Map<string, Map<string, string | null>>();
  for (const kind of ["contact", "deal"] as const) {
    const ids = changes.flatMap((c) => (c.ref.object === kind ? [c.ref.id] : []));
    if (ids.length) companies.set(kind, await companiesOf(kind, ids, ctx));
  }
  return changes.map((change) => {
    const companyId = companies.get(change.ref.object)?.get(change.ref.id);
    return companyId === undefined
      ? change
      : { ...change, values: { companyId, ...change.values } };
  });
}

function byId(a: string, b: string): number {
  const left = BigInt(a),
    right = BigInt(b);
  return left < right ? -1 : left === right ? 0 : 1;
}

async function firstRows(
  kind: RecordKind,
  index: number,
  pos: Position,
  limit: number,
  ctx: CrmContext,
) {
  const field = modified(kind);
  const ties = async (at: number, id: string, count: number) => {
    const result = await search(
      kind,
      [
        { propertyName: field, operator: "EQ", value: String(at) },
        { propertyName: "hs_object_id", operator: "GT", value: id },
      ],
      "hs_object_id",
      count,
      ctx,
    );
    let previous = id;
    for (const row of result) {
      const next = numericId(row.id);
      if (timestamp(kind, row) !== at || byId(next, previous) <= 0) return invalid();
      previous = next;
    }
    return result;
  };
  const head =
    index >= pos.kind && pos.at !== 0
      ? await ties(pos.at, index === pos.kind ? pos.id : "0", limit)
      : [];
  const room = limit - head.length;
  if (room === 0) return head;
  const range = await search(
    kind,
    [
      { propertyName: field, operator: "GT", value: String(pos.at) },
      { propertyName: field, operator: "LTE", value: String(pos.until) },
    ],
    field,
    room,
    ctx,
  );
  let previous = pos.at;
  for (const row of range) {
    const at = timestamp(kind, row);
    if (at <= pos.at || at > pos.until || at < previous) return invalid();
    previous = at;
  }
  if (range.length < room) return [...head, ...range];
  // Search sorts by only one field. Its last time might contain more IDs than fit
  // on this page. Re-read that tie by increasing ID before we advance the cursor.
  const boundary = previous;
  const complete = range.filter((row) => timestamp(kind, row) < boundary);
  const tail = await ties(boundary, "0", room - complete.length);
  if (tail.length !== room - complete.length)
    throw new CrmError("transient", "HubSpot changed this page during the read");
  return [...head, ...complete, ...tail];
}

export async function changes(
  cursor: string | null,
  ctx: CrmContext,
  limit: number,
): Promise<ChangePage> {
  const pos = start(cursor);
  const merged: { change: CrmChange; kind: number }[] = [];
  for (const [index, kind] of records.entries()) {
    const rows = await firstRows(kind, index, pos, limit, ctx);
    const needsCurrency =
      kind === "deal" &&
      rows.some((row) => {
        const p = obj(row.properties);
        return p.amount != null && !p.deal_currency_code;
      });
    const defaultCurrency = needsCurrency
      ? (await call(ctx, { method: "GET", path: accountPath })).companyCurrency
      : null;
    for (const row of rows)
      merged.push({ change: changed(kind, row, ctx, defaultCurrency), kind: index });
  }
  merged.sort(
    (a, b) =>
      Date.parse(a.change.at) - Date.parse(b.change.at) ||
      a.kind - b.kind ||
      byId(a.change.ref.id, b.change.ref.id),
  );
  const page = merged.slice(0, limit);
  const last = page.at(-1);
  const more = page.length === limit;
  const position =
    more && last
      ? {
          v: VERSION,
          until: pos.until,
          at: Date.parse(last.change.at),
          kind: last.kind,
          id: last.change.ref.id,
        }
      : { v: VERSION, until: pos.until, finished: true };
  const changes = await linked(
    page.map((p) => p.change),
    ctx,
  );
  return { changes, more, cursor: JSON.stringify(position) };
}
