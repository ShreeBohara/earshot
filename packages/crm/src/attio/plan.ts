import type { Capabilities, CrmValue, PlanInput, PlanResult } from "../adapter";
import { activityLine, withActivityLine } from "../plan/line";
import { buildPlan, type Draft, type PlanColumn } from "../plan/table";
import { MARK, names } from "./api";
export const capabilities: Capabilities = {
  objects: { company: true, contact: true, deal: true, note: true, task: true, meeting: false },
  idempotency: { records: "upsert", activities: "readback" },
  associations: "inline",
  changes: "full_scan",
  webhooks: false,
  owners: true,
  attribution: "key",
};
function properties(d: Draft, marker: string): Record<string, CrmValue> {
  switch (d.object) {
    case "company":
      return { name: d.values.name, [MARK]: marker };
    case "contact": {
      const v = d.values;
      return {
        ...(d.op === "create"
          ? {
              [MARK]: marker,
              name: [
                {
                  first_name: v.firstName ?? "",
                  last_name: v.lastName ?? "",
                  full_name: v.name ?? "",
                },
              ],
            }
          : {}),
        ...(v.email ? { email_addresses: [{ email_address: v.email }] } : {}),
        ...(v.phone
          ? { phone_numbers: [{ original_phone_number: v.phone, country_code: null }] }
          : {}),
        ...(v.title ? { job_title: v.title } : {}),
      };
    }
    case "deal": {
      const v = d.values;
      return {
        ...(d.op === "create" ? { [MARK]: marker, name: v.name ?? "" } : {}),
        ...(v.stage ? { stage: v.stage.stageId } : {}),
        ...(v.amount !== undefined ? { value: v.amount } : {}),
        ...(v.closeDate ? { close_date: v.closeDate } : {}),
      };
    }
    case "note":
      return {
        title: "Earshot debrief",
        format: "plaintext",
        content: d.values.body,
        created_at: d.values.at,
      };
    case "task": {
      const body = d.values.body.slice(0, -activityLine(marker).length).trim();
      return {
        content: withActivityLine(
          [d.values.title, body].filter(Boolean).join("\n\n"),
          marker,
          2000,
        ),
        format: "plaintext",
        deadline_at: d.values.dueDate ? d.values.dueAt : null,
        is_completed: false,
        assignees: d.values.ownerId
          ? [{ referenced_actor_type: "workspace-member", referenced_actor_id: d.values.ownerId }]
          : [],
      };
    }
    case "meeting":
      throw new TypeError("Attio meetings use notes");
  }
}
const column: PlanColumn = {
  crm: "Attio",
  capabilities,
  properties,
  checkField: (_, f) => names[f],
};
export function plan(input: PlanInput): PlanResult {
  const planned = buildPlan(input, column);
  if (!planned.ok) return planned;
  const writes = [];
  for (const w of planned.plan.writes) {
    if (w.object === "note" || w.object === "task") {
      writes.push(w);
      continue;
    }
    const props = { ...w.properties };
    if (w.op === "create" && w.object === "deal") {
      if (!input.rep.ownerId)
        return {
          ok: false,
          kind: "unmapped",
          field: "owner",
          reason: "New Attio deals require a mapped workspace member",
        };
      props.owner = [
        { referenced_actor_type: "workspace-member", referenced_actor_id: input.rep.ownerId },
      ];
    }
    for (const name of Object.keys(props)) {
      if (
        !input.schema.properties.some(
          (p) => p.object === w.object && p.name === name && (name !== MARK || p.unique),
        )
      ) {
        return {
          ok: false,
          kind: "unsupported",
          field: name === "value" ? "amount" : name === "close_date" ? "closeDate" : null,
          reason: "Attio lacks a writable attribute for this change",
        };
      }
    }
    writes.push({ ...w, properties: props });
  }
  return { ok: true, plan: { ...planned.plan, writes } };
}
