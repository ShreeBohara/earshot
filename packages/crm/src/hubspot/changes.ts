import type { FieldValue } from "@earshot/core";
import type { ChangePage, CrmChange, CrmContext } from "../adapter";
import { CrmError } from "../errors";
import {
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
type Position = { until: number; at: number; kind: number; id: string };
function start(cursor: string | null): Position {
  const now = Date.now();
  if (cursor === null) return { until: now, at: 0, kind: 0, id: "0" };
  let raw: unknown;
  try {
    raw = JSON.parse(cursor);
  } catch {
    return invalid();
  }
  const p = obj(raw);
  if (p.v !== 1 || !Number.isSafeInteger(p.until) || Number(p.until) < 0) return invalid();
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
          v: 1,
          until: pos.until,
          at: Date.parse(last.change.at),
          kind: last.kind,
          id: last.change.ref.id,
        }
      : { v: 1, until: pos.until, finished: true };
  return { changes: page.map((p) => p.change), more, cursor: JSON.stringify(position) };
}
