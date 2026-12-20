// Where a CRM value came from (Phase 7 WP3): the rep's approved proposal in a debrief, or a change
// made in the CRM. Pure: the loader reads the mirror's history (`crm_entity_changes`) and the
// viewer's approvals, and asks these.
//
// A change came from a debrief when it reached the mirror through sync (`source: "sync"`, which is
// how an approval lands: the outbox writes it, and the mirror records what the CRM then holds),
// after a proposal of the rep's that set that field of that record was approved, with no other
// change to the field in between, and the new value is the one the approval left (by
// `sameValue`). The latest such approval wins. Anything else, the demo CRM's "Simulate a CRM
// change" (`source: "demo"`) included, is a change made in the CRM. A field with no change
// recorded holds what the CRM held when Earshot first read it.
import type { FieldValue } from "@earshot/core";
import { DEAL_STAGE_LABELS } from "@/lib/inbox/copy";
import type { FieldChangeView, Provenance } from "./types";

/**
 * One approved value for one field of one record, from a proposal the rep reviewed. A new
 * record's approval has no record yet (`entityId` null): its `name` matches the record's arrival,
 * the change of its name from nothing.
 */
export interface Approval {
  readonly proposalId: string;
  readonly sessionId: string;
  readonly debriefAt: string;
  readonly entityId: string | null;
  readonly field: string;
  readonly value: FieldValue;
  readonly reviewedAt: string;
}

/** A row of the mirror's history. */
export interface ChangeRow {
  readonly id: string;
  readonly entityId: string;
  readonly field: string;
  readonly old: FieldValue;
  readonly new: FieldValue;
  readonly changedAt: string;
  readonly source: string;
}

/** Letters and digits only, in lower case: "Contract Sent", "contract sent", "contractsent". */
function compact(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 65 && code <= 90) out += String.fromCharCode(code + 32);
    else if ((code >= 97 && code <= 122) || (code >= 48 && code <= 57)) out += text[i];
  }
  return out;
}

/** A stage as one key: its id, or its words in the demo CRM's labels, compacted. */
function stageKey(value: string): string {
  const key = compact(value);
  for (const [id, label] of Object.entries(DEAL_STAGE_LABELS)) {
    if (compact(label) === key) return id;
  }
  return key;
}

/** A number from a number, or from text that is one ("48000"); null otherwise. */
function numberOf(value: FieldValue): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Whether two values of a field are the same as the CRM keeps them: a stage by its key (the
 * proposal says "contract sent", the CRM stores `contractsent`), an amount as a number, a date by
 * its day, and text without case or surrounding space.
 */
export function sameValue(field: string, a: FieldValue, b: FieldValue): boolean {
  if (a === null || b === null) return a === b;
  if (field === "stage" && typeof a === "string" && typeof b === "string") {
    return stageKey(a) === stageKey(b);
  }
  const x = numberOf(a);
  const y = numberOf(b);
  if (x !== null && y !== null) return x === y;
  if (typeof a === "string" && typeof b === "string") {
    if (field === "closeDate" || field === "dueDate" || field === "date") {
      return a.slice(0, 10) === b.slice(0, 10);
    }
    return a.trim().toLowerCase() === b.trim().toLowerCase();
  }
  return a === b;
}

/** Oldest first; changes at the same instant in id order. */
function chronological(a: ChangeRow, b: ChangeRow): number {
  return (
    Date.parse(a.changedAt) - Date.parse(b.changedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/**
 * Where each change to one field of one record came from, newest first, by the rule above.
 * `changes` are that field's history; `approvals` the rep's approved values for it.
 */
export function fieldHistory(
  changes: readonly ChangeRow[],
  approvals: readonly Approval[],
): FieldChangeView[] {
  const ordered = [...changes].sort(chronological);
  const views: FieldChangeView[] = ordered.map((change, i) => {
    const previous = i > 0 ? ordered[i - 1] : undefined;
    return {
      id: change.id,
      old: change.old,
      new: change.new,
      changedAt: change.changedAt,
      provenance: changeProvenance(change, previous?.changedAt ?? null, approvals),
    };
  });
  return views.reverse();
}

/** Where one change came from, given when the field last changed before it. */
export function changeProvenance(
  change: ChangeRow,
  previousChangedAt: string | null,
  approvals: readonly Approval[],
): FieldChangeView["provenance"] {
  const crm = { kind: "crm", changedAt: change.changedAt } as const;
  if (change.source !== "sync") return crm;
  const at = Date.parse(change.changedAt);
  const after = previousChangedAt === null ? -Infinity : Date.parse(previousChangedAt);
  const arrival = change.field === "name" && change.old === null;
  let best: Approval | null = null;
  for (const approval of approvals) {
    if (approval.field !== change.field) continue;
    const record =
      approval.entityId === null ? arrival : approval.entityId === change.entityId.toLowerCase();
    if (!record) continue;
    const reviewed = Date.parse(approval.reviewedAt);
    if (!(reviewed <= at && reviewed > after)) continue;
    if (!sameValue(change.field, approval.value, change.new)) continue;
    if (best === null || reviewed > Date.parse(best.reviewedAt)) best = approval;
  }
  return best === null
    ? crm
    : {
        kind: "debrief",
        sessionId: best.sessionId,
        debriefAt: best.debriefAt,
        proposalId: best.proposalId,
      };
}

/**
 * Where a field's value now came from: its latest change's, when that change left the value it
 * holds now; else the CRM's own, as Earshot read it.
 */
export function currentProvenance(
  field: string,
  value: FieldValue,
  history: readonly FieldChangeView[],
): Provenance {
  const latest = history[0];
  return latest && sameValue(field, latest.new, value) ? latest.provenance : { kind: "mirror" };
}
