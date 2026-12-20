// The commitment ledger (Phase 7 WP4; docs/adr/0059): a projection of the log plus the rep's own
// state, in one table. `rebuildProjections` writes the projection for a session; the status route
// (apps/web/lib/commitments) writes the rep's state with `updateCommitment`; the ledger reads the
// kept rate with `keptRates`.
//
// THE RULE. Each accepted commitment proposal (approved or edited, in the inbox, by an approval
// policy, or in a batch, and still accepted once synced or failed) has exactly one row, keyed by
// its proposal:
//
//   - The log owns the row's text, counterpart, due date, evidence, record, and when it was said.
//     A rebuild writes them as the log says, a reviewer's edits applied, every time.
//   - The rep owns its status. A rebuild never writes it: a new row starts `open`, and a rebuild
//     of an existing row leaves it as the rep set it.
//   - The owner is read from the rep's words (`@earshot/understanding/commitments`) until the rep
//     sets it (`owner_source = 'set'`); a rebuild never overwrites one the rep set.
//   - A proposal no longer accepted (its approval undone, the proposal rejected, or replaced by a
//     correction) loses its row if the rep never changed its status (`status_changed_at` is null).
//     If the rep did, the row stays, with `backed` false: no longer backed by an accepted proposal.
//     Accepted again, it's backed again, the rep's status intact.
//   - A correction's superseding proposal is a proposal of its own: once accepted, it brings its
//     own row.
//
// A rebuild replays the same log to the same rows: `updated_at` is the latest of the row's own
// times (its acceptance, the change that unbacked it, the rep's last change), never the clock's.
import {
  type ProposalStatus,
  type ProposalView,
  proposalTarget,
  type UtteranceView,
} from "@earshot/events";
import {
  type CommitmentOwner,
  inferOwner,
  type OwnerSource,
} from "@earshot/understanding/commitments";
import {
  and,
  type Column,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  notInArray,
  type SQL,
  sql,
  type TablesRelationalConfig,
} from "drizzle-orm";
import type { PgQueryResultHKT, PgTransaction } from "drizzle-orm/pg-core";
import { recordAudit } from "./audit-chain";
import { currentWorkspace, type TenantTransaction, timestamptz } from "./event-store";
import { commitments, crmEntities, sessions } from "./schema";

export type { CommitmentOwner } from "@earshot/understanding/commitments";

export const COMMITMENT_STATUSES = ["open", "kept", "missed", "cancelled"] as const;
export type CommitmentStatus = (typeof COMMITMENT_STATUSES)[number];

/** How a row's owner was decided: read from the words, assumed, or set by the rep. */
export type CommitmentOwnerSource = OwnerSource | "set";

/** A proposal's statuses that mean it's accepted: approved or edited, synced or not. */
export const ACCEPTED_STATUSES: ReadonlySet<ProposalStatus> = new Set([
  "approved",
  "edited",
  "synced",
  "failed",
]);

/** One field's evidence as a row keeps it: where the rep said it. */
export interface CommitmentEvidence {
  readonly field: string;
  readonly utteranceId: string;
  readonly span: readonly [number, number];
  readonly audioMs: readonly [number, number];
}

/** What the log says of an accepted commitment proposal's row. */
export interface CommitmentValues {
  readonly proposalId: string;
  readonly text: string;
  readonly counterpart: string | null;
  /** YYYY-MM-DD, or null. */
  readonly dueDate: string | null;
  readonly owner: CommitmentOwner;
  readonly ownerSource: OwnerSource;
  /** The record by ADR 0058's target rule, in lower case, before the mirror is consulted. */
  readonly entityId: string | null;
  /** When the turn that said it was said. */
  readonly saidAt: string;
  readonly evidence: readonly CommitmentEvidence[];
  /** When the proposal was accepted: the row's time. */
  readonly acceptedAt: string;
}

/** The evidence's fields in the order a row lists them: the promise, then who, then when. */
const FIELD_ORDER = ["text", "counterpart", "dueDate"];

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** A calendar date, YYYY-MM-DD, that exists; anything else is no date. */
export function isoDate(value: unknown): string | null {
  if (typeof value !== "string" || value.length !== 10) return null;
  if (value[4] !== "-" || value[7] !== "-") return null;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (![year, month, day].every(Number.isInteger)) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? value
    : null;
}

/** The proposal's values as its approval left them: the reviewer's edits applied. */
function acceptedValues(view: ProposalView): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(view.fields)) values[name] = field.value;
  for (const [name, edit] of Object.entries(view.review?.editDiff ?? {})) values[name] = edit.after;
  return values;
}

/** The latest of some ISO 8601 times, by the instant each names. */
function latestOf(first: string, ...rest: (string | null | undefined)[]): string {
  let latest = first;
  for (const time of rest) {
    if (time && Date.parse(time) > Date.parse(latest)) latest = time;
  }
  return latest;
}

/**
 * The row an accepted commitment proposal makes, from the log alone: its values with the
 * reviewer's edits, its owner as the rep's words say, its record by the target rule, and when it
 * was said. Null for a proposal that isn't an accepted commitment, or has no promise to keep.
 */
export function commitmentValues(
  view: ProposalView,
  utterances: ReadonlyMap<string, Pick<UtteranceView, "text" | "ts">>,
): CommitmentValues | null {
  if (view.type !== "commitment" || !ACCEPTED_STATUSES.has(view.status) || !view.review) {
    return null;
  }
  const values = acceptedValues(view);
  const promise = text(values.text);
  if (promise === null) return null;
  const counterpart = text(values.counterpart);
  const quoted = view.fields.text?.evidence;
  const turn = quoted ? utterances.get(quoted.utteranceId) : undefined;
  const reading = inferOwner({
    text: promise,
    counterpart,
    turn: turn && quoted ? { text: turn.text, span: quoted.span } : null,
  });
  const evidence: CommitmentEvidence[] = Object.entries(view.fields)
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([field, { evidence: e }]) => ({
      field,
      utteranceId: e.utteranceId,
      span: [e.span[0], e.span[1]],
      audioMs: [e.audioMs[0], e.audioMs[1]],
    }));
  return {
    proposalId: view.proposalId,
    text: promise,
    counterpart,
    dueDate: isoDate(values.dueDate),
    owner: reading.owner,
    ownerSource: reading.source,
    entityId: proposalTarget(view),
    saidAt: turn?.ts ?? view.ts,
    evidence,
    acceptedAt: latestOf(view.ts, view.review.ts),
  };
}

function rank(field: string): number {
  const at = FIELD_ORDER.indexOf(field);
  return at < 0 ? FIELD_ORDER.length : at;
}

function excluded(column: Column): SQL {
  return sql`excluded.${sql.identifier(column.name)}`;
}

/** The current row's own column, qualified, inside an upsert's SET. */
function current(column: Column): SQL {
  return sql`${commitments}.${sql.identifier(column.name)}`;
}

/** When a proposal stopped being accepted: its latest review, or the correction that replaced it. */
function unbackedAt(view: ProposalView, views: readonly ProposalView[]): string {
  const replacement = view.supersededBy
    ? views.find((other) => other.proposalId === view.supersededBy)
    : undefined;
  return latestOf(view.ts, view.review?.ts, replacement?.ts);
}

/**
 * Writes the session's commitments from its replayed log, by the rule above. Called by
 * `rebuildProjections` after the proposals, which the rows reference.
 */
export async function writeCommitments(
  tx: TenantTransaction,
  sessionId: string,
  projections: {
    readonly proposals: readonly ProposalView[];
    readonly utterances: readonly UtteranceView[];
  },
): Promise<void> {
  const turns = new Map(projections.utterances.map((turn) => [turn.utteranceId, turn]));
  const rows: CommitmentValues[] = [];
  for (const view of projections.proposals) {
    const row = commitmentValues(view, turns);
    if (row) rows.push(row);
  }
  const backed = rows.map((row) => row.proposalId);

  // No longer accepted: gone if the rep never changed its status, else kept and marked.
  const unbacked = and(
    eq(commitments.sessionId, sessionId),
    backed.length > 0 ? notInArray(commitments.proposalId, backed) : undefined,
  );
  await tx.delete(commitments).where(and(unbacked, isNull(commitments.statusChangedAt)));
  const stays = await tx
    .select({ proposalId: commitments.proposalId })
    .from(commitments)
    .where(and(unbacked, eq(commitments.backed, true)));
  for (const { proposalId } of stays) {
    const view = projections.proposals.find((proposal) => proposal.proposalId === proposalId);
    const at = view ? unbackedAt(view, projections.proposals) : null;
    await tx
      .update(commitments)
      .set({
        backed: false,
        updatedAt: at
          ? sql`greatest(${commitments.updatedAt}, ${timestamptz(at)})`
          : commitments.updatedAt,
      })
      .where(and(eq(commitments.sessionId, sessionId), eq(commitments.proposalId, proposalId)));
  }
  if (rows.length === 0) return;

  const mirrored = await mirroredRecords(tx, rows);
  await tx
    .insert(commitments)
    .values(
      rows.map((row) => ({
        workspaceId: currentWorkspace,
        sessionId,
        proposalId: row.proposalId,
        owner: row.owner,
        ownerSource: row.ownerSource,
        counterpart: row.counterpart,
        text: row.text,
        dueDate: row.dueDate,
        backed: true,
        entityId: row.entityId !== null && mirrored.has(row.entityId) ? row.entityId : null,
        saidAt: timestamptz(row.saidAt),
        evidence: row.evidence as unknown[],
        createdAt: timestamptz(row.acceptedAt),
        updatedAt: timestamptz(row.acceptedAt),
      })),
    )
    .onConflictDoUpdate({
      target: [commitments.workspaceId, commitments.proposalId],
      set: {
        text: excluded(commitments.text),
        counterpart: excluded(commitments.counterpart),
        dueDate: excluded(commitments.dueDate),
        evidence: excluded(commitments.evidence),
        entityId: excluded(commitments.entityId),
        saidAt: excluded(commitments.saidAt),
        backed: sql`true`,
        // The rep's owner stands; a read one follows the words.
        owner: sql`case when ${current(commitments.ownerSource)} = 'set' then ${current(commitments.owner)} else ${excluded(commitments.owner)} end`,
        ownerSource: sql`case when ${current(commitments.ownerSource)} = 'set' then 'set' else ${excluded(commitments.ownerSource)} end`,
        updatedAt: sql`greatest(${current(commitments.updatedAt)}, ${excluded(commitments.updatedAt)})`,
      },
      // Only this session's row: another session's proposal with the same id is an error.
      setWhere: sql`${current(commitments.sessionId)} = ${excluded(commitments.sessionId)}`,
    });
}

/** The rows' records that the workspace's mirror holds, as stored ids. */
async function mirroredRecords(
  tx: TenantTransaction,
  rows: readonly CommitmentValues[],
): Promise<Set<string>> {
  const ids = [...new Set(rows.flatMap((row) => (row.entityId ? [row.entityId] : [])))].filter(
    (id) => UUID.test(id),
  );
  if (ids.length === 0) return new Set();
  const found = await tx
    .select({ id: crmEntities.id })
    .from(crmEntities)
    .where(inArray(crmEntities.id, ids));
  return new Set(found.map((row) => row.id));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A change the rep makes: a status, or who owns the promise. */
export type CommitmentChange =
  | { readonly status: CommitmentStatus }
  | { readonly owner: CommitmentOwner };

/** A row as the rep's change left it. */
export interface CommitmentState {
  readonly id: string;
  readonly status: CommitmentStatus;
  readonly owner: CommitmentOwner;
  readonly ownerSource: CommitmentOwnerSource;
  /** Null until the rep changes the status. */
  readonly statusChangedAt: string | null;
}

export interface CommitmentUpdateOutcome {
  readonly commitment: CommitmentState;
  /** False when the row already said so: nothing written, nothing audited. */
  readonly changed: boolean;
}

/**
 * The rep's change to one of their commitments, inside the caller's tenant transaction: the new
 * status (with when and who), or the owner (which the rep then owns: `owner_source = 'set'`), and
 * one `commitment.updated` audit entry with the old and new value. Setting what the row already
 * says writes nothing, so a resend is harmless; confirming an assumed owner is a change of its
 * source. Null when the workspace has no such commitment from the user's own debriefs.
 */
export async function updateCommitment<
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
>(
  tx: PgTransaction<TQueryResult, TFullSchema, TSchema>,
  input: {
    readonly id: string;
    readonly userId: string;
    readonly change: CommitmentChange;
    readonly now: Date;
  },
): Promise<CommitmentUpdateOutcome | null> {
  const id = input.id.toLowerCase();
  if (!UUID.test(id)) return null;
  const [row] = await tx
    .select({
      id: commitments.id,
      status: commitments.status,
      owner: commitments.owner,
      ownerSource: commitments.ownerSource,
      statusChangedAt: commitments.statusChangedAt,
    })
    .from(commitments)
    .innerJoin(
      sessions,
      and(
        eq(sessions.workspaceId, commitments.workspaceId),
        eq(sessions.id, commitments.sessionId),
      ),
    )
    .where(and(eq(commitments.id, id), eq(sessions.userId, input.userId)))
    .for("update", { of: commitments });
  if (!row) return null;
  const before: CommitmentState = {
    id: row.id,
    status: row.status as CommitmentStatus,
    owner: row.owner as CommitmentOwner,
    ownerSource: row.ownerSource as CommitmentOwnerSource,
    statusChangedAt: row.statusChangedAt?.toISOString() ?? null,
  };
  const now = input.now.toISOString();
  const { change } = input;
  if ("status" in change) {
    if (before.status === change.status) return { commitment: before, changed: false };
    await tx
      .update(commitments)
      .set({
        status: change.status,
        statusChangedAt: input.now,
        statusChangedBy: input.userId,
        updatedAt: sql`greatest(${commitments.updatedAt}, ${timestamptz(now)})`,
      })
      .where(eq(commitments.id, id));
    await recordAudit(tx, [
      {
        action: "commitment.updated",
        subjectType: "commitment",
        subjectId: id,
        detail: { field: "status", from: before.status, to: change.status },
      },
    ]);
    return {
      commitment: { ...before, status: change.status, statusChangedAt: now },
      changed: true,
    };
  }
  if (before.owner === change.owner && before.ownerSource === "set") {
    return { commitment: before, changed: false };
  }
  await tx
    .update(commitments)
    .set({
      owner: change.owner,
      ownerSource: "set",
      updatedAt: sql`greatest(${commitments.updatedAt}, ${timestamptz(now)})`,
    })
    .where(eq(commitments.id, id));
  await recordAudit(tx, [
    {
      action: "commitment.updated",
      subjectType: "commitment",
      subjectId: id,
      detail: {
        field: "owner",
        from: before.owner,
        to: change.owner,
        ...(before.ownerSource === "set" ? {} : { fromSource: before.ownerSource }),
      },
    },
  ]);
  return { commitment: { ...before, owner: change.owner, ownerSource: "set" }, changed: true };
}

/** The kept rate's window: the last 90 days by due date, today included. */
export const KEPT_RATE_DAYS = 90;
/** The fewest kept and missed promises the rate is shown for. */
export const KEPT_RATE_MIN = 3;

export interface KeptRate {
  readonly kept: number;
  readonly missed: number;
  /** kept ÷ (kept + missed), or null below `KEPT_RATE_MIN` of them: not enough yet. */
  readonly rate: number | null;
}

/** The day `days` before `day` (both YYYY-MM-DD). */
export function daysBefore(day: string, days: number): string {
  const [year, month, date] = day.split("-").map(Number);
  const at = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, (date ?? 1) - days));
  return at.toISOString().slice(0, 10);
}

/**
 * The user's kept rate per owner: of their commitments due in the last `KEPT_RATE_DAYS` days up
 * to `today` (a YYYY-MM-DD in their time zone), how many they marked kept out of kept and missed.
 * Open and cancelled ones don't count, and neither do ones with no due date or due later.
 */
export async function keptRates<
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
>(
  tx: PgTransaction<TQueryResult, TFullSchema, TSchema>,
  input: { readonly userId: string; readonly today: string },
): Promise<Record<CommitmentOwner, KeptRate>> {
  const today = isoDate(input.today);
  if (today === null) throw new RangeError(`keptRates: today must be YYYY-MM-DD`);
  const counts = await tx
    .select({
      owner: commitments.owner,
      kept: sql<number>`count(*) filter (where ${commitments.status} = 'kept')`.mapWith(Number),
      missed: sql<number>`count(*) filter (where ${commitments.status} = 'missed')`.mapWith(Number),
    })
    .from(commitments)
    .innerJoin(
      sessions,
      and(
        eq(sessions.workspaceId, commitments.workspaceId),
        eq(sessions.id, commitments.sessionId),
      ),
    )
    .where(
      and(
        eq(sessions.userId, input.userId),
        isNotNull(commitments.dueDate),
        gt(commitments.dueDate, daysBefore(today, KEPT_RATE_DAYS)),
        lte(commitments.dueDate, today),
        inArray(commitments.status, ["kept", "missed"]),
      ),
    )
    .groupBy(commitments.owner);
  const rate = (owner: CommitmentOwner): KeptRate => {
    const row = counts.find((count) => count.owner === owner);
    const kept = row?.kept ?? 0;
    const missed = row?.missed ?? 0;
    return { kept, missed, rate: kept + missed >= KEPT_RATE_MIN ? kept / (kept + missed) : null };
  };
  return { rep: rate("rep"), prospect: rate("prospect") };
}
