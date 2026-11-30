import type { CrmObject, ExternalRef, FieldValue } from "@earshot/core";
import type { CallCost, CrmContext, RenderContext } from "../adapter";
import { CrmError, errorFromResponse, networkError } from "../errors";
import { type RequestSpec, requestOf } from "../render";

export const ROOT = "/crm/objects/2026-09";
export const MARKER = "earshot_write_id";
export const plural = {
  company: "companies",
  contact: "contacts",
  deal: "deals",
  note: "notes",
  task: "tasks",
  meeting: "meetings",
} as const;
export const records = ["company", "contact", "deal"] as const;
export type RecordKind = (typeof records)[number];
export const bodyField = {
  note: "hs_note_body",
  task: "hs_task_body",
  meeting: "hs_meeting_body",
} as const;
export const fields = {
  amount: "amount",
  stage: "dealstage",
  closeDate: "closedate",
  title: "jobtitle",
  email: "email",
  phone: "phone",
} as const;

export function invalid(): never {
  throw new CrmError("unknown", "HubSpot returned an unexpected response");
}
export function obj(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
export function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(obj) : invalid();
}
export function str(v: unknown): string {
  return typeof v === "string" && v.length > 0 ? v : invalid();
}
export function numericId(value: unknown): string {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  return typeof value === "string" && /^[1-9]\d*$/.test(value) ? value : invalid();
}
export function after(response: Record<string, unknown>): string | null {
  if (response.paging == null) return null;
  const next = obj(response.paging).next;
  return next == null ? null : str(obj(next).after);
}
export function pin(ctx: RenderContext) {
  if (ctx.connection.apiBase !== "https://api.hubapi.com")
    throw new CrmError("forbidden", "HubSpot requires its fixed API origin");
}
export function ref(object: CrmObject, id: unknown, ctx: RenderContext): ExternalRef {
  const typeId = { contact: "0-1", company: "0-2", deal: "0-3" }[object as RecordKind];
  const idText = numericId(id);
  return {
    object,
    id: idText,
    url: typeId
      ? `https://app.hubspot.com/contacts/${encodeURIComponent(ctx.connection.accountId)}/record/${typeId}/${idText}`
      : null,
  };
}
export function recordPath(object: CrmObject, id: string): string {
  return `${ROOT}/${plural[object]}/${encodeURIComponent(id)}`;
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
    throw networkError(undefined, { crm: "HubSpot" });
  }
  if (!response.ok) {
    const error = (await response.json().catch(() => null)) as {
      category?: string;
      errors?: { context?: { propertyName?: string[] } }[];
    } | null;
    const property = error?.errors?.[0]?.context?.propertyName?.[0];
    const field = Object.entries(fields).find(([, name]) => name === property)?.[0];
    const categories = new Set([
      "VALIDATION_ERROR",
      "CONFLICT",
      "INVALID_AUTHENTICATION",
      "MISSING_SCOPES",
      "RATE_LIMIT",
      "OBJECT_NOT_FOUND",
    ]);
    const code = error?.category && categories.has(error.category) ? error.category : null;
    throw errorFromResponse(response.status, { field, code }, response.headers, { crm: "HubSpot" });
  }
  if (response.status === 204) return {};
  try {
    return obj(await response.json());
  } catch {
    return invalid();
  }
}
export async function maybe(ctx: CrmContext, path: string) {
  try {
    return await call(ctx, { method: "GET", path });
  } catch (e) {
    if (e instanceof CrmError && e.kind === "not_found") return null;
    throw e;
  }
}
export function value(field: string, raw: unknown): FieldValue {
  if (raw == null || raw === "") return null;
  if (field === "amount") {
    if (typeof raw !== "number" && (typeof raw !== "string" || raw.trim() === "")) return invalid();
    const n = Number(raw);
    return Number.isFinite(n) ? n : invalid();
  }
  if (typeof raw !== "string") return invalid();
  if (field === "closedate") {
    const day = new Date(raw);
    return Number.isNaN(day.valueOf()) ? invalid() : day.toISOString().slice(0, 10);
  }
  return raw;
}
