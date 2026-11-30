import type { Capabilities, CrmValue, PlanInput, PlanResult } from "../adapter";
import { buildPlan, type Draft, type PlanColumn } from "../plan/table";
import { bodyField, fields, MARKER } from "./api";

export const capabilities: Capabilities = {
  objects: { contact: true, company: true, deal: true, note: true, task: true, meeting: true },
  idempotency: { records: "upsert", activities: "readback" },
  associations: "separate",
  changes: "modified_since",
  webhooks: false,
  owners: true,
  attribution: "key",
};
function properties(d: Draft, marker: string): Record<string, CrmValue> {
  switch (d.object) {
    case "company":
      return { name: d.values.name, [MARKER]: marker };
    case "contact": {
      const v = d.values;
      return {
        ...(d.op === "create" ? { [MARKER]: marker } : {}),
        ...(v.firstName ? { firstname: v.firstName } : {}),
        ...(v.lastName ? { lastname: v.lastName } : {}),
        ...(v.email ? { email: v.email } : {}),
        ...(v.phone ? { phone: v.phone } : {}),
        ...(v.title ? { jobtitle: v.title } : {}),
      };
    }
    case "deal": {
      const v = d.values;
      return {
        ...(d.op === "create" ? { [MARKER]: marker } : {}),
        ...(v.name ? { dealname: v.name } : {}),
        ...(v.pipelineId ? { pipeline: v.pipelineId } : {}),
        ...(v.stage ? { dealstage: v.stage.stageId } : {}),
        ...(v.amount !== undefined
          ? {
              amount: String(v.amount),
              ...(d.op === "create" ? { deal_currency_code: "USD" } : {}),
            }
          : {}),
        ...(v.closeDate ? { closedate: v.closeDate } : {}),
      };
    }
    case "note":
      return { hs_timestamp: d.values.at, hs_note_body: d.values.body };
    case "meeting":
      return {
        hs_timestamp: d.values.startsAt,
        hs_meeting_start_time: d.values.startsAt,
        hs_meeting_title: d.values.title,
        hs_meeting_body: d.values.body,
      };
    case "task":
      return {
        hs_timestamp: d.values.dueAt,
        hs_task_body: d.values.body,
        hs_task_subject: d.values.title,
        hs_task_status: "NOT_STARTED",
        hs_task_type: "TODO",
        ...(d.values.ownerId ? { hubspot_owner_id: d.values.ownerId } : {}),
      };
  }
}
const column: PlanColumn = {
  crm: "HubSpot",
  capabilities,
  properties,
  checkField: (_object, field) => fields[field],
};
export function plan(input: PlanInput): PlanResult {
  const currency = input.proposal.fields.amount?.norm?.currency;
  if (currency !== undefined && currency !== "USD")
    return {
      ok: false,
      kind: "unsupported",
      field: "amount",
      reason: "HubSpot amount writes require USD",
    };
  const result = buildPlan(input, column);
  if (!result.ok) return result;
  if (
    result.plan.writes.some((w) => w.object === "meeting" && w.op === "create") &&
    !input.rep.ownerId
  ) {
    return {
      ok: false,
      kind: "unmapped",
      field: "owner",
      reason: "HubSpot meetings require a mapped owner",
    };
  }
  const writes = result.plan.writes.map((w) =>
    w.object === "meeting" && w.op === "create" && input.rep.ownerId
      ? { ...w, properties: { ...w.properties, hubspot_owner_id: input.rep.ownerId } }
      : w,
  );
  for (const w of writes) {
    if (
      w.op === "create" &&
      !(w.object in bodyField) &&
      !input.schema.properties.some((p) => p.object === w.object && p.name === MARKER && p.unique)
    ) {
      return {
        ok: false,
        kind: "unsupported",
        field: null,
        reason: "HubSpot needs a unique Earshot write ID property for this record type",
      };
    }
  }
  // The table's terminal activity and its sole association fit a single atomic create.
  // Record batch upserts cannot carry associations; their link retains its own index.
  const link = writes.at(-1),
    activity = writes.at(-2);
  if (
    link?.op === "associate" &&
    activity?.op === "create" &&
    activity.object in bodyField &&
    link.ref &&
    "write" in link.ref &&
    link.ref.write === activity.index
  ) {
    writes.splice(activity.index, 2, { ...activity, associate: link.associate });
  }
  return { ok: true, plan: { ...result.plan, writes } };
}
