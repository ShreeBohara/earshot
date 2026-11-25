// The sync's log writer (Phase 6 WP3, spec §4.5, decisions 4 to 6; docs/adr/0040): the log part of
// a job's claim, record, failure, and conflict, in the caller's `withTenant` transaction as the
// session's user, as Phase 5's writers append reviews (ADR-0032):
//
// 1. the session's advisory lock, the one `appendEvents` takes;
// 2. the log, folded, and each event checked against it as it stands with the events before it:
//    `checkSyncEvent` for the sync's own, and `checkReview` from the `sync` origin for the reopen
//    after a conflict (`checkSyncAppend` in `@earshot/crm/outbox`, which the memory world shares);
// 3. the append after the log's last seq;
// 4. `rebuildProjections`;
// 5. one audit row an event (ids and codes only), and one checkpoint (`request: "sync"`), last:
//    the session's lock first, then the workspace's audit lock, which the audit trigger holds
//    until commit.
//
// Without a signer it refuses before writing anything (`AuditUnavailableError`): nothing reaches
// the log without its trail.
import {
  checkSyncAppend,
  type SyncAppend,
  type SyncAppendOptions,
  type SyncAppendOutcome,
  syncAuditEntries,
} from "@earshot/crm/outbox";
import { tierOf as defaultTierOf } from "@earshot/understanding/tiers";
import type { TablesRelationalConfig } from "drizzle-orm";
import type { PgQueryResultHKT, PgTransaction } from "drizzle-orm/pg-core";
import { recordAudit, writeCheckpoint } from "./audit-chain";
import {
  appendEvents,
  isStoredUuid,
  lastSeqInWorkspace,
  lockSession,
  readEvents,
  UnknownSessionError,
} from "./event-store";
import { rebuildProjections } from "./projections";
import { AuditUnavailableError } from "./reviews";

/** `SyncAppendOptions`, with a signer that may be missing: then the append fails closed. */
export type SyncLogOptions = Omit<SyncAppendOptions, "signer"> & {
  readonly signer: SyncAppendOptions["signer"] | null;
};

/**
 * Appends the outbox's events to a session's log (see the top of this file). `connectionId` is the
 * job's connection, which every sync event's audit row names (null for the demo CRM). Answers the
 * appended events, or the first event a writer's rule refused, having written nothing.
 */
export async function appendSyncEvents<
  TQueryResult extends PgQueryResultHKT,
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
>(
  tx: PgTransaction<TQueryResult, TFullSchema, TSchema>,
  sessionId: string,
  events: readonly SyncAppend[],
  connectionId: string | null,
  options: SyncLogOptions,
): Promise<SyncAppendOutcome> {
  if (!options.signer) {
    throw new AuditUnavailableError(
      "sync events need an audit checkpoint, and EARSHOT_AUDIT_SIGNING_KEY isn't usable here",
    );
  }
  if (!isStoredUuid(sessionId)) throw new UnknownSessionError(sessionId);
  await lockSession(tx, sessionId);
  const lastSeq = await lastSeqInWorkspace(tx, sessionId);
  if (lastSeq === undefined) throw new UnknownSessionError(sessionId);
  const log = await readEvents(tx, sessionId);
  const check = checkSyncAppend(sessionId, log, events, {
    now: options.now,
    newId: options.newId,
    tierOf: options.tierOf ?? defaultTierOf,
  });
  if (!check.ok) return check;
  if (check.drafts.length === 0) return { ok: true, appended: [] };
  const appended = await appendEvents(tx, sessionId, lastSeq, check.drafts);
  await rebuildProjections(tx, sessionId);
  const audit = await recordAudit(tx, await syncAuditEntries(appended, connectionId));
  await writeCheckpoint(tx, options.signer, audit.head, "sync", options.now);
  return { ok: true, appended };
}
