import type { FieldValue } from "@earshot/core";
import type { ChangePage, CrmChange, CrmContext } from "../adapter";
import { CrmError } from "../errors";
import { call, invalid, type Kind, kinds, list, obj, path, ref, slug, str, uuid } from "./api";
import { current, read } from "./values";

/** The attribute that links a person or a deal to its company. */
const link = { contact: "company", deal: "associated_company" } as const;

/**
 * The company a person or a deal belongs to. Attio answers it with the record's other values, as a
 * reference: https://docs.attio.com/rest-api/attribute-types/attribute-types-record-reference
 * Both attributes hold one company as Attio makes them. Should a workspace's hold several, the
 * lowest id is the one, so that every scan gives the same answer.
 */
function companyOf(k: keyof typeof link, row: Record<string, unknown>): string | null {
  const companies = current(row, link[k]).flatMap((v) =>
    v.target_object === slug.company ? [uuid(v.target_record_id)] : [],
  );
  return companies.sort()[0] ?? null;
}

function changed(k: Kind, row: Record<string, unknown>, ctx: CrmContext): CrmChange {
  const values: Record<string, FieldValue> = {};
  if (k !== "company") values.companyId = companyOf(k, row);
  const columns =
    k === "deal"
      ? { stage: "stage", amount: "value", closeDate: "close_date" }
      : k === "contact"
        ? { email: "email_addresses", title: "job_title", phone: "phone_numbers" }
        : {};
  for (const [key, attr] of Object.entries(columns)) {
    try {
      values[key] = read(row, attr);
    } catch (e) {
      if (!(e instanceof CrmError) || e.kind !== "unsupported") throw e;
      values[key] = null;
    }
  }
  const props = obj(row.values);
  let updated = Date.parse(str(row.created_at));
  if (!Number.isFinite(updated)) return invalid();
  for (const attrs of Object.values(props)) {
    for (const a of list(attrs)) {
      for (const time of [a.active_from, a.active_until])
        if (time != null) {
          const at = Date.parse(str(time));
          if (!Number.isFinite(at)) return invalid();
          updated = Math.max(updated, at);
        }
    }
  }
  const value = current(row, "name")[0],
    name = k === "contact" ? value?.full_name : value?.value;
  return {
    kind: "changed",
    ref: ref(k, row, ctx),
    name: typeof name === "string" ? name : null,
    at: new Date(updated).toISOString(),
    values,
  };
}
function order(c: CrmChange): string {
  return [c.at, c.ref.object, c.ref.id].join("|");
}
function position(cursor: string | null): { previous: string | null; until: number } {
  if (cursor === null || cursor === "full:v1") return { previous: null, until: Date.now() };
  if (!cursor.startsWith("page:v1|")) return invalid();
  const [cutoff, at, kind, id, ...rest] = cursor.slice(8).split("|");
  const until = Number(cutoff);
  if (!Number.isSafeInteger(until) || until <= 0) return invalid();
  if (!at || !Number.isFinite(Date.parse(at)) || !kinds.some((k) => k === kind) || rest.length)
    return invalid();
  uuid(id);
  return { previous: [at, kind, id].join("|"), until };
}
export async function changes(
  cursor: string | null,
  ctx: CrmContext,
  size: number,
): Promise<ChangePage> {
  const { previous, until } = position(cursor);
  const objects = list((await call(ctx, { method: "GET", path: "/v2/objects" })).data);
  const rows: CrmChange[] = [];
  for (const k of kinds) {
    if (!objects.some((o) => o.api_slug === slug[k])) continue;
    let ended = false;
    const seen = new Set<string>();
    for (let offset = 0; offset <= 2000; offset += 100) {
      const page = list(
        (
          await call(
            ctx,
            {
              method: "POST",
              path: `${path(k)}/query`,
              body: { limit: 100, offset, sorts: [{ attribute: "record_id", direction: "asc" }] },
            },
            "search",
          )
        ).data,
      );
      if (page.length > 100) return invalid();
      if (offset === 2000 && page.length) break;
      for (const row of page) {
        const change = changed(k, row, ctx);
        if (seen.has(change.ref.id))
          throw new CrmError("transient", "Attio records moved during the scan");
        seen.add(change.ref.id);
        if (Date.parse(change.at) <= until && (previous === null || order(change) > previous))
          rows.push(change);
      }
      if (page.length < 100) {
        ended = true;
        break;
      }
    }
    if (!ended)
      throw new CrmError("unsupported", "Attio full scan exceeds 2,000 records in an object");
  }
  rows.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
  const changes = rows.slice(0, size),
    last = changes.at(-1),
    more = rows.length > size;
  return { changes, more, cursor: more && last ? `page:v1|${until}|${order(last)}` : "full:v1" };
}
