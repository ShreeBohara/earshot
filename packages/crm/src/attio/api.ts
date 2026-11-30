import type { CrmObject, ExternalRef } from "@earshot/core";
import type { CallCost, CrmContext, RenderContext } from "../adapter";
import { CrmError, errorFromResponse, networkError } from "../errors";
import { type RequestSpec, requestOf } from "../render";
export const kinds = ["company", "contact", "deal"] as const;
export type Kind = (typeof kinds)[number];
export const slug = { company: "companies", contact: "people", deal: "deals" } as const;
export const MARK = "earshot_write_id";
export const names = {
  stage: "stage",
  amount: "value",
  closeDate: "close_date",
  title: "job_title",
  email: "email_addresses",
  phone: "phone_numbers",
} as const;
export function invalid(): never {
  throw new CrmError("unknown", "Attio returned an unexpected response");
}
export function obj(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return invalid();
  return v as Record<string, unknown>;
}
export function list(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? v.map(obj) : invalid();
}
export function str(v: unknown): string {
  return typeof v === "string" && v.length ? v : invalid();
}
export function uuid(v: unknown): string {
  return typeof v === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
    ? v
    : invalid();
}
export function pin(ctx: RenderContext) {
  if (ctx.connection.apiBase !== "https://api.attio.com")
    throw new CrmError("forbidden", "Attio requires its fixed API origin");
}
export async function call(
  ctx: CrmContext,
  spec: RequestSpec,
  kind: CallCost["kind"] = "read",
): Promise<Record<string, unknown>> {
  pin(ctx);
  let response: Response;
  try {
    response = await ctx.fetch(requestOf(spec, ctx), { kind });
  } catch (e) {
    if (e instanceof CrmError) throw e;
    throw networkError(undefined, { crm: "Attio" });
  }
  if (!response.ok) {
    const err = (await response.json().catch(() => null)) as { code?: string } | null;
    if (response.status === 409 && err?.code === "concurrent_write_conflict")
      throw new CrmError("transient", "Attio rejected a concurrent write", {
        status: 409,
        code: "concurrent_write_conflict",
      });
    if (err?.code === "multiple_match_results")
      throw new CrmError("unsupported", "Attio found several matching records", {
        status: response.status,
        code: "multiple_match_results",
      });
    if (response.status === 409 && err?.code !== "uniqueness_conflict")
      throw new CrmError("unknown", "Attio reported a conflict", { status: 409 });
    const code =
      err?.code &&
      ["uniqueness_conflict", "value_not_found", "validation_type", "validation_error"].includes(
        err.code,
      )
        ? err.code
        : null;
    throw errorFromResponse(
      code === "uniqueness_conflict" ? 409 : response.status,
      { code },
      response.headers,
      { crm: "Attio" },
    );
  }
  try {
    return obj(await response.json());
  } catch {
    return invalid();
  }
}
export function path(k: Kind, id?: string) {
  return `/v2/objects/${slug[k]}/records${id === undefined ? "" : `/${encodeURIComponent(id)}`}`;
}
export function ref(kind: CrmObject, row: Record<string, unknown>, ctx: CrmContext): ExternalRef {
  const id = obj(row.id);
  if (uuid(id.workspace_id) !== ctx.connection.accountId) return invalid();
  const record = uuid(id[kind === "note" ? "note_id" : kind === "task" ? "task_id" : "record_id"]);
  const url =
    typeof row.web_url === "string" && row.web_url.startsWith("https://app.attio.com/")
      ? row.web_url
      : null;
  return { object: kind, id: record, url };
}
export async function lookup(ctx: CrmContext, k: Kind, attribute: string, match: string) {
  const rows = list(
    (
      await call(
        ctx,
        {
          method: "POST",
          path: `${path(k)}/query`,
          body: { filter: { [attribute]: match }, limit: 2 },
        },
        "search",
      )
    ).data,
  );
  if (rows.length > 1) return invalid();
  return rows[0] ?? null;
}
export async function one(ctx: CrmContext, k: Kind, id: string) {
  try {
    const row = obj((await call(ctx, { method: "GET", path: path(k, id) })).data);
    if (ref(k, row, ctx).id !== id) return invalid();
    return row;
  } catch (e) {
    if (e instanceof CrmError && e.kind === "not_found") return null;
    throw e;
  }
}
