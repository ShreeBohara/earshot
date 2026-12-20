// Loading the commitment ledger (Phase 7 WP4, docs/adr/0059) inside the viewer's tenant
// transaction: the commitments from the viewer's own debriefs, each with its account (by ADR
// 0058's records, lib/accounts/load.ts), its quoted words, and its debrief; today in the rep's
// time zone; and the kept rates. The ledger page and the account page share it.
import { isIanaTimeZone } from "@earshot/core";
import { keptRates, schema } from "@earshot/db";
import { and, desc, eq, inArray, isNotNull, type SQL } from "drizzle-orm";
import { type AccountViewer, accountRecordIds, recordAccounts } from "../accounts/load";
import type { TenantTx } from "../auth/viewer";
import { dayIn, isDay } from "./day";
import { openInOrder } from "./groups";
import type {
  AccountCommitmentsView,
  HeardWords,
  Ledger,
  LedgerAccount,
  LedgerCommitment,
  OwnerSource,
} from "./types";

/** The most commitments one load reads: the newest said. */
export const LEDGER_LIMIT = 1_000;

/**
 * The rep's time zone: their latest debrief's (session.started v2 records the zone the rep was
 * in), or UTC when no debrief says. "Today" and "overdue" are counted in it (docs/adr/0059).
 */
export async function repTimeZone(tx: TenantTx, viewer: AccountViewer): Promise<string> {
  const { sessions } = schema;
  const [row] = await tx
    .select({ timeZone: sessions.timeZone })
    .from(sessions)
    .where(
      and(
        eq(sessions.workspaceId, viewer.workspaceId),
        eq(sessions.userId, viewer.userId),
        isNotNull(sessions.timeZone),
      ),
    )
    .orderBy(desc(sessions.startedAt))
    .limit(1);
  const zone = row?.timeZone;
  return zone && isIanaTimeZone(zone) ? zone : "UTC";
}

/** The evidence entries a row keeps, as stored. */
interface StoredEvidence {
  readonly field?: unknown;
  readonly utteranceId?: unknown;
  readonly span?: unknown;
  readonly audioMs?: unknown;
}

function pair(value: unknown): readonly [number, number] | null {
  return Array.isArray(value) &&
    value.length === 2 &&
    value.every((n) => typeof n === "number" && Number.isFinite(n))
    ? [value[0] as number, value[1] as number]
    : null;
}

/** The promise's own quote: the `text` field's evidence, else the first a row keeps. */
function promiseEvidence(evidence: unknown) {
  if (!Array.isArray(evidence)) return null;
  const entries = evidence as StoredEvidence[];
  const entry = entries.find((each) => each.field === "text") ?? entries[0];
  if (!entry || typeof entry.utteranceId !== "string") return null;
  const span = pair(entry.span);
  const audioMs = pair(entry.audioMs);
  return span && audioMs ? { utteranceId: entry.utteranceId, span, audioMs } : null;
}

/**
 * The viewer's commitments (`where` narrows them), newest said first, each read for the page; and
 * whether there were more than `LEDGER_LIMIT`.
 */
async function commitmentsOf(
  tx: TenantTx,
  viewer: AccountViewer,
  where: SQL | undefined,
): Promise<{ rows: LedgerCommitment[]; truncated: boolean }> {
  const { commitments, sessions, utterances } = schema;
  const found = await tx
    .select({
      id: commitments.id,
      proposalId: commitments.proposalId,
      text: commitments.text,
      counterpart: commitments.counterpart,
      dueDate: commitments.dueDate,
      owner: commitments.owner,
      ownerSource: commitments.ownerSource,
      status: commitments.status,
      backed: commitments.backed,
      statusChangedAt: commitments.statusChangedAt,
      saidAt: commitments.saidAt,
      entityId: commitments.entityId,
      evidence: commitments.evidence,
      sessionId: sessions.id,
      startedAt: sessions.startedAt,
      endedAt: sessions.endedAt,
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
        eq(commitments.workspaceId, viewer.workspaceId),
        eq(sessions.userId, viewer.userId),
        where,
      ),
    )
    .orderBy(desc(commitments.saidAt), desc(commitments.id))
    .limit(LEDGER_LIMIT + 1);
  const shown = found.slice(0, LEDGER_LIMIT);

  const quotes = new Map(shown.map((row) => [row.id, promiseEvidence(row.evidence)]));
  const turnIds = [
    ...new Set([...quotes.values()].flatMap((quote) => (quote ? [quote.utteranceId] : []))),
  ];
  const turns = new Map<string, string>();
  if (turnIds.length > 0) {
    const rows = await tx
      .select({ id: utterances.id, text: utterances.text })
      .from(utterances)
      .where(and(eq(utterances.workspaceId, viewer.workspaceId), inArray(utterances.id, turnIds)));
    for (const row of rows) turns.set(row.id, row.text);
  }
  const accounts = await recordAccounts(
    tx,
    viewer,
    shown.flatMap((row) => (row.entityId ? [row.entityId] : [])),
  );

  const rows = shown.map((row): LedgerCommitment => {
    const quote = quotes.get(row.id) ?? null;
    const turn = quote ? turns.get(quote.utteranceId) : undefined;
    const [start, end] = quote?.span ?? [0, 0];
    const heard: HeardWords | null =
      quote && turn !== undefined && start >= 0 && start < end && end <= turn.length
        ? { turn, span: [start, end], audioMs: quote.audioMs }
        : null;
    const account: LedgerAccount | null = row.entityId
      ? (accounts.get(row.entityId) ?? null)
      : null;
    return {
      id: row.id,
      proposalId: row.proposalId,
      text: row.text,
      counterpart: row.counterpart,
      dueDate: isDay(row.dueDate) ? row.dueDate : null,
      owner: row.owner === "prospect" ? "prospect" : "rep",
      ownerSource: row.ownerSource as OwnerSource,
      status: row.status as LedgerCommitment["status"],
      backed: row.backed,
      statusChangedAt: row.statusChangedAt?.toISOString() ?? null,
      saidAt: row.saidAt.toISOString(),
      account,
      heard,
      session: {
        sessionId: row.sessionId,
        startedAt: row.startedAt.toISOString(),
        endedAt: row.endedAt?.toISOString() ?? null,
      },
    };
  });
  return { rows, truncated: found.length > LEDGER_LIMIT };
}

/**
 * /commitments: the viewer's commitments, or `account`'s (its company's records, ADR 0058) when
 * the workspace holds it; today in the rep's zone; and the kept rates over all of them.
 */
export async function loadLedger(
  tx: TenantTx,
  viewer: AccountViewer,
  options: { readonly now: Date; readonly account?: string | null },
): Promise<Ledger> {
  const { commitments } = schema;
  const timeZone = await repTimeZone(tx, viewer);
  const today = dayIn(options.now, timeZone);
  const asked = options.account?.trim() ? options.account.trim() : null;
  const filter = asked ? await accountRecordIds(tx, viewer, asked) : null;
  const { rows, truncated } = await commitmentsOf(
    tx,
    viewer,
    filter ? inArray(commitments.entityId, [...filter.ids]) : undefined,
  );
  return {
    commitments: rows,
    today,
    timeZone,
    rates: await keptRates(tx, { userId: viewer.userId, today }),
    account: filter?.account ?? null,
    accountMissing: asked !== null && filter === null,
    truncated,
  };
}

/** The account page's commitments: the account's open ones, both sides, overdue first. */
export async function loadAccountCommitments(
  tx: TenantTx,
  viewer: AccountViewer,
  accountId: string,
  options: { readonly now: Date },
): Promise<AccountCommitmentsView | null> {
  const { commitments } = schema;
  const filter = await accountRecordIds(tx, viewer, accountId);
  if (!filter) return null;
  const today = dayIn(options.now, await repTimeZone(tx, viewer));
  const { rows } = await commitmentsOf(
    tx,
    viewer,
    and(inArray(commitments.entityId, [...filter.ids]), eq(commitments.status, "open")),
  );
  return { open: openInOrder(rows, today), today };
}
