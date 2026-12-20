import type { CrmAssociationType, CrmContext, CrmOwner, CrmSchema } from "../adapter";
import {
  after,
  call,
  invalid,
  list,
  MARKER,
  maybe,
  numericId,
  obj,
  plural,
  records,
  str,
} from "./api";
export const accountPath = "/account-info/2026-09/details";
/** Whether a deal stage closes its deal, where HubSpot says: `metadata.isClosed`, "true" or "false". */
function closedOf(stage: Record<string, unknown>): { closed?: boolean } {
  const { metadata } = stage;
  const flag =
    metadata !== null && typeof metadata === "object"
      ? (metadata as Record<string, unknown>).isClosed
      : undefined;
  if (flag === true || flag === "true") return { closed: true };
  if (flag === false || flag === "false") return { closed: false };
  return {};
}
export async function schema(ctx: CrmContext): Promise<CrmSchema> {
  const pipelines = list(
    (await call(ctx, { method: "GET", path: "/crm/pipelines/2026-09/deals" })).results,
  );
  const stages = pipelines.flatMap((p) =>
    list(p.stages)
      .filter((s) => s.archived !== true)
      .map((s) => ({
        stageId: str(s.id),
        pipelineId: str(p.id),
        label: str(s.label),
        ...closedOf(s),
      })),
  );
  const owners: CrmOwner[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page = await call(ctx, {
      method: "GET",
      path: `/crm/owners/2026-09?limit=100${cursor === null ? "" : `&after=${encodeURIComponent(cursor)}`}`,
    });
    for (const owner of list(page.results)) {
      owners.push({
        ownerId: numericId(owner.id),
        email: typeof owner.email === "string" ? owner.email : null,
        name:
          [owner.firstName, owner.lastName]
            .filter((s) => typeof s === "string" && s.length)
            .join(" ") || null,
      });
    }
    cursor = after(page);
    if (cursor !== null) {
      if (seen.has(cursor) || seen.size >= 1000) return invalid();
      seen.add(cursor);
    }
  } while (cursor !== null);
  const associations: CrmAssociationType[] = [];
  for (const from of ["contact", "deal", "note", "task", "meeting"] as const) {
    const targets = from === "contact" || from === "deal" ? (["company"] as const) : records;
    for (const to of targets) {
      const page = await call(ctx, {
        method: "GET",
        path: `/crm/associations/2026-09/${plural[from]}/${plural[to]}/labels`,
      });
      const unlabeled = list(page.results).filter(
        (a) => a.category === "HUBSPOT_DEFINED" && a.label === null,
      );
      if (unlabeled.length > 1) return invalid();
      if (unlabeled[0])
        associations.push({ from, to, type: Number(numericId(unlabeled[0].typeId)) });
    }
  }
  const properties = [];
  for (const object of records) {
    const p = await maybe(ctx, `/crm/properties/2026-09/${plural[object]}/${MARKER}`);
    if (p !== null && p.name === MARKER)
      properties.push({
        object,
        name: MARKER,
        unique:
          p.hasUniqueValue === true &&
          p.type === "string" &&
          p.archived !== true &&
          (p.modificationMetadata === undefined ||
            obj(p.modificationMetadata).readOnlyValue !== true),
      });
  }
  return { stages, owners, associations, properties };
}
