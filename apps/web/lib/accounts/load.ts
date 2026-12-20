// The account pages' read model (Phase 7 WP3): the workspace's companies for /accounts, and one
// company's header, people, timeline, and turns for /accounts/[id]. Every read runs inside the
// viewer's tenant transaction (`withTenant`), so row-level security confines it to the workspace:
// another workspace's company is simply not there, and the page is a 404.
//
// Records are the workspace's (the CRM's mirror is shared by its members); debriefs are the
// viewer's own, as in the inbox ("your debriefs"). Which turns belong to an account is
// ./membership.ts's rule; where a CRM value came from is ./provenance.ts's; how the timeline
// pages is ./timeline.ts's. Every deal stage read from the mirror leaves here as the CRM's label
// (./stages.ts), from the connections' cached schemas, read once per request: in the list, the
// header's values and their history, and the timeline's changes.
//
// Scale (target): a workspace of a few hundred companies, an account of tens of debriefs. The list
// counts the workspace's companies, reads the viewer's debriefs and their proposals' targets, the
// companies those are about, the rest of the list by name, and the listed companies' records and
// changes: what it reads grows with the list and the viewer's debriefs, not the workspace. The
// search past the list scans the workspace's companies' names and domains. An account reads its
// records, its debriefs' turns and proposals, and its records' history. No query here needs an
// index the schema lacks at that size.

import {
  type FieldValue,
  PROPOSAL_TYPE_FIELDS,
  type ProposalFieldV2,
  type ProposalTypeV2,
  type TargetV2,
} from "@earshot/core";
import { DEMO_CRM_EXTERNAL_ID_PREFIX, schema } from "@earshot/db";
import type { ProposalStatus, SessionRecap } from "@earshot/events";
import type { TimelineSource } from "@earshot/understanding/timeline";
import { and, asc, count, eq, inArray, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import type { TenantTx } from "../auth/viewer";
import {
  focusedOn,
  type MemberProposal,
  memberTurns,
  proposalTarget,
  proposalTurns,
  recordTarget,
} from "./membership";
import { type Approval, type ChangeRow, currentProvenance, fieldHistory } from "./provenance";
import { searchQuery } from "./search";
import { resolveStage, type ShownStage, type StageBook, stageBook } from "./stages";
import { interleave, newestFirst, planPage } from "./timeline";
import {
  type AccountDeal,
  type AccountHeader,
  type AccountList,
  type AccountPerson,
  type AccountRow,
  type AccountSearch,
  type AccountView,
  DEAL_FIELDS,
  type FieldChangeView,
  type TimelineChange,
  type TimelineDebrief,
  type TimelinePage,
  type TimelineProposal,
  type TimelineTurn,
} from "./types";

/**
 * Whether the workspace is connected to a CRM (a connection not disconnected): then its accounts
 * are that CRM's, and the sample account histories, which need the demo CRM, aren't offered.
 */
export async function hasCrmConnection(tx: TenantTx, workspaceId: string): Promise<boolean> {
  const { crmConnections } = schema;
  const [row] = await tx
    .select({ id: crmConnections.id })
    .from(crmConnections)
    .where(
      and(eq(crmConnections.workspaceId, workspaceId), ne(crmConnections.status, "disconnected")),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * The stages each of the workspace's CRM connections lists, from its cached schema, read once per
 * request (./stages.ts). A disconnected connection's schema is gone with its credentials, so its
 * records' stages read as their ids, or as words for an opaque one.
 */
async function stagesOf(tx: TenantTx, workspaceId: string): Promise<StageBook> {
  const { crmConnections } = schema;
  return stageBook(
    await tx
      .select({
        id: crmConnections.id,
        stages: sql<unknown>`${crmConnections.cachedSchema} -> 'stages'`,
      })
      .from(crmConnections)
      .where(eq(crmConnections.workspaceId, workspaceId)),
  );
}

/** A deal record's stage, as the pages show it: its connection's label for it. */
function dealStage(
  stages: StageBook,
  row: { connectionId: string | null; properties: Record<string, unknown> },
  value: unknown = row.properties.stage,
): ShownStage | null {
  return resolveStage(stages, row.connectionId, value, row.properties.pipelineId);
}

/**
 * The most companies /accounts lists, but for more the viewer has debriefs in (target: a workspace
 * holds a few hundred). The search past the list finds the rest.
 */
export const ACCOUNT_LIST_LIMIT = 500;
/** The most companies the search past the list answers with. */
export const ACCOUNT_SEARCH_LIMIT = 50;
/** The most turns the reader is handed: the newest, when an account has more. */
export const ACCOUNT_TURN_LIMIT = 2_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AccountViewer {
  readonly userId: string;
  readonly workspaceId: string;
}

/** A record's id in its source, which its contacts and deals name as `companyId`. */
function sourceIdOf(row: { connectionId: string | null; externalId: string }): string {
  return row.connectionId === null && row.externalId.startsWith(DEMO_CRM_EXTERNAL_ID_PREFIX)
    ? row.externalId.slice(DEMO_CRM_EXTERNAL_ID_PREFIX.length)
    : row.externalId;
}

const companyKey = (connectionId: string | null, sourceId: string) =>
  `${connectionId ?? ""}\u0000${sourceId}`;

/** A JSON scalar from a property, or null. */
function scalar(value: unknown): FieldValue {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? value
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function numeric(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** What orders an account's deals: whether each is closed, its close date, and its name. */
interface DealKey {
  readonly closed: boolean;
  readonly closeDate: string | null;
  readonly name: string;
}

/** The deal to show first: open ones by close date (soonest first), then closed, latest first. */
function dealOrder(a: DealKey, b: DealKey): number {
  if (a.closed !== b.closed) return a.closed ? 1 : -1;
  const dateA = a.closeDate ?? "";
  const dateB = b.closeDate ?? "";
  if (dateA !== dateB) {
    if (dateA === "") return 1;
    if (dateB === "") return -1;
    return a.closed ? (dateA < dateB ? 1 : -1) : dateA < dateB ? -1 : 1;
  }
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/** The proposal columns the membership rule reads, as a `MemberProposal` without its evidence. */
function memberTargets(row: {
  status: string;
  linked: string | null;
  company: string | null;
  chosen: unknown;
}): Pick<MemberProposal, "status" | "target" | "review"> {
  const chosen =
    row.chosen !== null && typeof row.chosen === "object" && "entityId" in row.chosen
      ? { entityId: text((row.chosen as { entityId: unknown }).entityId) }
      : null;
  return {
    status: row.status as ProposalStatus,
    target: {
      entityId: row.linked,
      company: row.company ? { entityId: row.company, evidence: { utteranceId: "" } } : null,
    },
    review: chosen ? { target: chosen } : null,
  };
}

/** A company as the list reads it. */
interface ListedCompany {
  readonly id: string;
  readonly name: string;
  readonly connectionId: string | null;
  readonly externalId: string;
  readonly domain: string | null;
}

/** Adds `sessionIds` to `key`'s set in `sets`. */
function addAll(sets: Map<string, Set<string>>, key: string, sessionIds: Iterable<string>): void {
  const set = sets.get(key) ?? new Set<string>();
  for (const id of sessionIds) set.add(id);
  sets.set(key, set);
}

/**
 * /accounts: the workspace's companies, each with its open deal, and the viewer's debriefs in it
 * by ./membership.ts's rule; most recent activity first. Every company the viewer has a debrief
 * in is listed, whatever its name; the rest fill the list by name, up to `ACCOUNT_LIST_LIMIT`.
 * `total` counts the workspace's companies: the search finds those the list leaves out
 * (`searchCompanies`).
 */
export async function listAccounts(tx: TenantTx, viewer: AccountViewer): Promise<AccountList> {
  const { crmEntities, crmEntityChanges, proposals, sessions } = schema;
  const inWorkspace = eq(crmEntities.workspaceId, viewer.workspaceId);
  const isCompany = and(inWorkspace, eq(crmEntities.kind, "company"));
  const [counted] = await tx.select({ total: count() }).from(crmEntities).where(isCompany);
  const total = counted?.total ?? 0;
  if (total === 0) return { accounts: [], total: 0, truncated: false };

  const mine = and(
    eq(sessions.workspaceId, viewer.workspaceId),
    eq(sessions.userId, viewer.userId),
  );
  const sessionRows = await tx
    .select({
      id: sessions.id,
      startedAt: sessions.startedAt,
      focusEntityId: sessions.focusEntityId,
      // Spelled out: inside the subquery an unqualified `id` would be the utterance's.
      turns: sql<boolean>`exists (select 1 from "utterances" where "utterances"."session_id" = "sessions"."id" and "utterances"."witness" = 'biased')`,
    })
    .from(sessions)
    .where(mine);
  const targetRows = await tx
    .select({
      sessionId: proposals.sessionId,
      status: proposals.status,
      linked: sql<
        string | null
      >`coalesce(${proposals.target} ->> 'entityId', ${proposals.targetEntityId}::text)`,
      company: sql<string | null>`${proposals.target} -> 'company' ->> 'entityId'`,
      chosen: sql<unknown>`${proposals.review} -> 'target'`,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.workspaceId, viewer.workspaceId),
        notInArray(proposals.status, ["superseded", "rejected"]),
        inArray(proposals.sessionId, tx.select({ id: sessions.id }).from(sessions).where(mine)),
      ),
    );

  // The records the viewer's debriefs are about: one a debrief was recorded on (with a turn), or
  // one a proposal targets, which a turn of the debrief made.
  const startedAt = new Map(sessionRows.map((row) => [row.id, row.startedAt]));
  const about = new Map<string, Set<string>>();
  for (const row of sessionRows) {
    if (row.turns && row.focusEntityId) addAll(about, row.focusEntityId.toLowerCase(), [row.id]);
  }
  for (const row of targetRows) {
    const target = proposalTarget(memberTargets(row));
    if (target && startedAt.has(row.sessionId)) addAll(about, target, [row.sessionId]);
  }

  // Their accounts, which the list always holds: each company among them, and the company each
  // contact or deal among them names (the one on its connection whose source id is its
  // `companyId`).
  const companyColumns = {
    id: crmEntities.id,
    name: crmEntities.name,
    connectionId: crmEntities.connectionId,
    externalId: crmEntities.externalId,
    domain: sql<string | null>`${crmEntities.properties} ->> 'domain'`,
  };
  // A target that isn't a record's id names nothing; the column would refuse it.
  const aboutIds = [...about.keys()].filter((id) => UUID.test(id));
  const touched =
    aboutIds.length === 0
      ? []
      : await tx
          .select({
            ...companyColumns,
            kind: crmEntities.kind,
            companyId: sql<string | null>`${crmEntities.properties} ->> 'companyId'`,
          })
          .from(crmEntities)
          .where(and(inWorkspace, inArray(crmEntities.id, aboutIds)));
  const listed = new Map<string, ListedCompany>();
  const debriefs = new Map<string, Set<string>>();
  const named = new Map<string, { sourceId: string; connectionId: string | null }>();
  const namedBy = new Map<string, Set<string>>();
  for (const row of touched) {
    const sessionIds = about.get(row.id) ?? [];
    if (row.kind === "company") {
      listed.set(row.id, row);
      addAll(debriefs, row.id, sessionIds);
    } else if (row.companyId) {
      const key = companyKey(row.connectionId, row.companyId);
      named.set(key, { sourceId: row.companyId, connectionId: row.connectionId });
      addAll(namedBy, key, sessionIds);
    }
  }
  if (named.size > 0) {
    // A demo company's external id carries the demo CRM's prefix; its records name it without.
    const externalIds = new Set<string>();
    for (const { sourceId, connectionId } of named.values()) {
      externalIds.add(sourceId);
      if (connectionId === null) externalIds.add(`${DEMO_CRM_EXTERNAL_ID_PREFIX}${sourceId}`);
    }
    const companies = await tx
      .select(companyColumns)
      .from(crmEntities)
      .where(and(isCompany, inArray(crmEntities.externalId, [...externalIds])));
    for (const company of companies) {
      const sessionIds = namedBy.get(companyKey(company.connectionId, sourceIdOf(company)));
      if (!sessionIds) continue;
      listed.set(company.id, company);
      addAll(debriefs, company.id, sessionIds);
    }
  }

  // The rest of the list, by name.
  const room = ACCOUNT_LIST_LIMIT - listed.size;
  if (room > 0) {
    const rest = await tx
      .select(companyColumns)
      .from(crmEntities)
      .where(
        and(
          isCompany,
          listed.size > 0 ? notInArray(crmEntities.id, [...listed.keys()]) : undefined,
        ),
      )
      .orderBy(asc(crmEntities.name), asc(crmEntities.id))
      .limit(room);
    for (const company of rest) listed.set(company.id, company);
  }
  const shown = [...listed.values()];

  // The listed companies' contacts and deals, and when each of their records last changed.
  const sourceIds = [...new Set(shown.map(sourceIdOf))];
  const ofListed = and(
    inWorkspace,
    inArray(crmEntities.kind, ["contact", "deal"]),
    inArray(sql`${crmEntities.properties} ->> 'companyId'`, sourceIds),
  );
  const records = await tx
    .select({
      id: crmEntities.id,
      kind: crmEntities.kind,
      name: crmEntities.name,
      connectionId: crmEntities.connectionId,
      companyId: sql<string | null>`${crmEntities.properties} ->> 'companyId'`,
      stage: sql<string | null>`${crmEntities.properties} ->> 'stage'`,
      pipelineId: sql<string | null>`${crmEntities.properties} ->> 'pipelineId'`,
      amount: sql<unknown>`${crmEntities.properties} -> 'amount'`,
      closeDate: sql<string | null>`${crmEntities.properties} ->> 'closeDate'`,
      currency: sql<string | null>`${crmEntities.properties} ->> 'currency'`,
    })
    .from(crmEntities)
    .where(ofListed);
  const changeRows = await tx
    .select({
      entityId: crmEntityChanges.entityId,
      at: sql<Date>`max(${crmEntityChanges.changedAt})`.mapWith(crmEntityChanges.changedAt),
    })
    .from(crmEntityChanges)
    .where(
      and(
        eq(crmEntityChanges.workspaceId, viewer.workspaceId),
        inArray(
          crmEntityChanges.entityId,
          tx
            .select({ id: crmEntities.id })
            .from(crmEntities)
            .where(or(and(isCompany, inArray(crmEntities.id, [...listed.keys()])), ofListed)),
        ),
      ),
    )
    .groupBy(crmEntityChanges.entityId);

  // Each record's account: the listed company on its connection whose source id is its
  // `companyId`.
  const bySource = new Map(
    shown.map((company) => [companyKey(company.connectionId, sourceIdOf(company)), company.id]),
  );
  const accountOf = new Map<string, string>(shown.map((company) => [company.id, company.id]));
  const deals = new Map<string, (typeof records)[number][]>();
  for (const record of records) {
    const account = record.companyId
      ? bySource.get(companyKey(record.connectionId, record.companyId))
      : undefined;
    if (!account) continue;
    accountOf.set(record.id, account);
    if (record.kind === "deal") deals.set(account, [...(deals.get(account) ?? []), record]);
  }
  const lastChange = new Map<string, number>();
  for (const row of changeRows) {
    const account = accountOf.get(row.entityId);
    if (!account) continue;
    const at = row.at.getTime();
    lastChange.set(account, Math.max(lastChange.get(account) ?? -Infinity, at));
  }

  const stages = await stagesOf(tx, viewer.workspaceId);
  const accounts: AccountRow[] = shown.map((company) => {
    const sessionsIn = [...(debriefs.get(company.id) ?? [])];
    let last: number | null = null;
    for (const id of sessionsIn) {
      const at = startedAt.get(id)?.getTime();
      if (at !== undefined && (last === null || at > last)) last = at;
    }
    const changed = lastChange.get(company.id) ?? null;
    const activity = last === null ? changed : changed === null ? last : Math.max(last, changed);
    const open = (deals.get(company.id) ?? [])
      .map((deal) => {
        const stage = resolveStage(stages, deal.connectionId, deal.stage, deal.pipelineId);
        return {
          stage: stage?.value ?? null,
          closed: stage?.closed ?? false,
          closeDate: text(deal.closeDate),
          name: deal.name,
          amount: numeric(deal.amount),
          currency: text(deal.currency),
        };
      })
      .filter((deal) => !deal.closed)
      .sort(dealOrder)[0];
    return {
      id: company.id,
      name: company.name,
      domain: text(company.domain),
      deal: open ? { stage: open.stage, amount: open.amount, currency: open.currency } : null,
      lastDebriefAt: last === null ? null : new Date(last).toISOString(),
      debriefs: sessionsIn.length,
      lastActivityAt: activity === null ? null : new Date(activity).toISOString(),
    };
  });
  accounts.sort((a, b) => {
    if (a.lastActivityAt !== b.lastActivityAt) {
      if (a.lastActivityAt === null) return 1;
      if (b.lastActivityAt === null) return -1;
      return a.lastActivityAt < b.lastActivityAt ? 1 : -1;
    }
    return a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1;
  });
  return { accounts, total, truncated: total > accounts.length };
}

/** `text` as a LIKE pattern that matches only itself: `%`, `_`, and `\` escaped with `\`. */
function likeLiteral(text: string): string {
  let out = "";
  for (const char of text)
    out += char === "%" || char === "_" || char === "\\" ? `\\${char}` : char;
  return out;
}

/**
 * The search past the list (`GET /api/accounts?q=`): the workspace's companies whose name or
 * domain holds the query as a substring, ignoring case, by name. `%`, `_`, and `\` in it match
 * themselves. At most `ACCOUNT_SEARCH_LIMIT`, and whether more match. The query is taken as
 * `searchQuery` leaves it (trimmed, at most 100 characters); an empty one finds nothing.
 */
export async function searchCompanies(
  tx: TenantTx,
  viewer: AccountViewer,
  query: string,
): Promise<AccountSearch> {
  const words = searchQuery(query);
  if (words === "") return { accounts: [], more: false };
  const { crmEntities } = schema;
  const pattern = `%${likeLiteral(words)}%`;
  const domain = sql<string | null>`${crmEntities.properties} ->> 'domain'`;
  const rows = await tx
    .select({ id: crmEntities.id, name: crmEntities.name, domain })
    .from(crmEntities)
    .where(
      and(
        eq(crmEntities.workspaceId, viewer.workspaceId),
        eq(crmEntities.kind, "company"),
        or(
          sql`${crmEntities.name} ilike ${pattern} escape '\\'`,
          sql`${domain} ilike ${pattern} escape '\\'`,
        ),
      ),
    )
    .orderBy(asc(crmEntities.name), asc(crmEntities.id))
    .limit(ACCOUNT_SEARCH_LIMIT + 1);
  return {
    accounts: rows
      .slice(0, ACCOUNT_SEARCH_LIMIT)
      .map((row) => ({ id: row.id, name: row.name, domain: text(row.domain) })),
    more: rows.length > ACCOUNT_SEARCH_LIMIT,
  };
}

type EntityRow = {
  id: string;
  kind: string;
  name: string;
  connectionId: string | null;
  externalId: string;
  properties: Record<string, unknown>;
};

type ProposalRow = typeof schema.proposals.$inferSelect;

interface Turn {
  readonly id: string;
  readonly sessionId: string;
  readonly seq: number;
  readonly text: string;
  readonly recordedAt: string;
}

interface MemberSession {
  readonly sessionId: string;
  readonly startedAt: string;
  readonly focusEntityId: string | null;
  readonly focused: boolean;
  readonly recap: unknown;
  readonly turns: readonly Turn[];
  readonly proposals: readonly ProposalRow[];
}

/** Everything one account's page and its timeline's pages read. */
interface AccountState {
  readonly company: EntityRow;
  readonly records: ReadonlyMap<string, EntityRow>;
  /** Names of records outside the account that its debriefs mention, by id. */
  readonly names: ReadonlyMap<string, string>;
  /** Newest first. */
  readonly sessions: readonly MemberSession[];
  /** The records' history, a stage's values as their CRM's labels. */
  readonly changes: readonly ChangeRow[];
  readonly histories: ReadonlyMap<string, FieldChangeView[]>;
  readonly stages: StageBook;
}

const historyKey = (entityId: string, field: string) => `${entityId}\u0000${field}`;

/** A proposal row as the membership rule reads it. */
function memberProposal(row: ProposalRow): MemberProposal {
  const target = (row.target as Partial<TargetV2> | null) ?? null;
  const review = row.review as { target?: { entityId: string | null } | null } | null;
  return {
    status: row.status as ProposalStatus,
    target: {
      entityId: target?.entityId ?? row.targetEntityId,
      mention: target?.mention ?? null,
      company: target?.company ?? null,
    },
    review: review ? { target: review.target ?? null } : null,
    fields: (row.fields ?? {}) as Record<string, ProposalFieldV2>,
  };
}

/** The proposal's fields as its approval left them: the reviewer's edits applied. */
function approvedFields(row: ProposalRow): Record<string, FieldValue> {
  const values: Record<string, FieldValue> = {};
  for (const [name, field] of Object.entries((row.fields ?? {}) as Record<string, ProposalFieldV2>))
    values[name] = field.value;
  const edits = (row.review as { editDiff?: Record<string, { after: FieldValue }> | null } | null)
    ?.editDiff;
  for (const [name, edit] of Object.entries(edits ?? {}))
    if (name in values) values[name] = edit.after;
  return values;
}

/** The record fields each approved proposal set, for ./provenance.ts. */
function approvalsOf(sessions: readonly MemberSession[]): Approval[] {
  const approvals: Approval[] = [];
  for (const session of sessions) {
    for (const row of session.proposals) {
      if (!["approved", "edited", "synced"].includes(row.status) || !row.reviewedAt) continue;
      const values = approvedFields(row);
      const record = recordTarget(memberProposal(row));
      const base = {
        proposalId: row.id,
        sessionId: session.sessionId,
        debriefAt: session.startedAt,
        reviewedAt: row.reviewedAt.toISOString(),
      };
      const fields =
        row.type === "deal_update"
          ? ["stage", "amount", "closeDate"]
          : row.type === "contact"
            ? record === null
              ? ["name"]
              : ["title", "email", "phone"]
            : [];
      for (const field of fields) {
        const value = values[field];
        if (value === undefined || value === null) continue;
        approvals.push({ ...base, entityId: record, field, value });
      }
    }
  }
  return approvals;
}

/** The account's company and records, or null when the workspace has no such company. */
async function accountRecords(
  tx: TenantTx,
  viewer: AccountViewer,
  id: string,
): Promise<{ company: EntityRow; records: EntityRow[] } | null> {
  if (!UUID.test(id)) return null;
  const { crmEntities } = schema;
  const columns = {
    id: crmEntities.id,
    kind: crmEntities.kind,
    name: crmEntities.name,
    connectionId: crmEntities.connectionId,
    externalId: crmEntities.externalId,
    properties: crmEntities.properties,
  };
  const inWorkspace = eq(crmEntities.workspaceId, viewer.workspaceId);
  const [company] = await tx
    .select(columns)
    .from(crmEntities)
    .where(and(inWorkspace, eq(crmEntities.id, id.toLowerCase()), eq(crmEntities.kind, "company")))
    .limit(1);
  if (!company) return null;
  const members = await tx
    .select(columns)
    .from(crmEntities)
    .where(
      and(
        inWorkspace,
        inArray(crmEntities.kind, ["contact", "deal"]),
        company.connectionId === null
          ? isNull(crmEntities.connectionId)
          : eq(crmEntities.connectionId, company.connectionId),
        sql`${crmEntities.properties} ->> 'companyId' = ${sourceIdOf(company)}`,
      ),
    )
    .orderBy(asc(crmEntities.name), asc(crmEntities.id));
  return { company, records: [company, ...members] };
}

/** An account as the commitment ledger names it (Phase 7 WP4): its company's id and name. */
export interface AccountName {
  readonly id: string;
  readonly name: string;
}

/**
 * The account's company and its records' ids (ADR 0058's set: the company, and the contacts and
 * deals that name it), or null when the workspace has no such company. The commitment ledger's
 * `?account=` filter and the account page's commitments read this set (docs/adr/0059).
 */
export async function accountRecordIds(
  tx: TenantTx,
  viewer: AccountViewer,
  id: string,
): Promise<{ readonly account: AccountName; readonly ids: readonly string[] } | null> {
  const found = await accountRecords(tx, viewer, id);
  return found
    ? {
        account: { id: found.company.id, name: found.company.name },
        ids: found.records.map((record) => record.id),
      }
    : null;
}

/**
 * Each record's account, by `accountRecords`' rule read the other way: a company is its own, and a
 * contact or deal belongs to the company on the same connection whose source id is its
 * `companyId`. Records with no account (a contact of no company, an id not in the mirror) are left
 * out.
 */
export async function recordAccounts(
  tx: TenantTx,
  viewer: AccountViewer,
  ids: readonly string[],
): Promise<Map<string, AccountName>> {
  const wanted = [...new Set(ids.filter((id) => UUID.test(id)).map((id) => id.toLowerCase()))];
  const accounts = new Map<string, AccountName>();
  if (wanted.length === 0) return accounts;
  const { crmEntities } = schema;
  const inWorkspace = eq(crmEntities.workspaceId, viewer.workspaceId);
  const rows = await tx
    .select({
      id: crmEntities.id,
      kind: crmEntities.kind,
      name: crmEntities.name,
      connectionId: crmEntities.connectionId,
      companyId: sql<string | null>`${crmEntities.properties} ->> 'companyId'`,
    })
    .from(crmEntities)
    .where(and(inWorkspace, inArray(crmEntities.id, wanted)));
  const members: { id: string; connectionId: string | null; companyId: string }[] = [];
  for (const row of rows) {
    if (row.kind === "company") accounts.set(row.id, { id: row.id, name: row.name });
    else if ((row.kind === "contact" || row.kind === "deal") && row.companyId) {
      members.push({ id: row.id, connectionId: row.connectionId, companyId: row.companyId });
    }
  }
  if (members.length === 0) return accounts;
  const externalIds = new Set(
    members.flatMap((member) => [
      member.companyId,
      `${DEMO_CRM_EXTERNAL_ID_PREFIX}${member.companyId}`,
    ]),
  );
  const companies = await tx
    .select({
      id: crmEntities.id,
      name: crmEntities.name,
      connectionId: crmEntities.connectionId,
      externalId: crmEntities.externalId,
    })
    .from(crmEntities)
    .where(
      and(
        inWorkspace,
        eq(crmEntities.kind, "company"),
        inArray(crmEntities.externalId, [...externalIds]),
      ),
    );
  const bySource = new Map(
    companies.map((company) => [companyKey(company.connectionId, sourceIdOf(company)), company]),
  );
  for (const member of members) {
    const company = bySource.get(companyKey(member.connectionId, member.companyId));
    if (company) accounts.set(member.id, { id: company.id, name: company.name });
  }
  return accounts;
}

/** When a turn was said: its event's time, else its session's start plus its end offset. */
function recordedAt(row: { ts: Date | null; endedMs: number }, startedAt: Date): string {
  return (row.ts ?? new Date(startedAt.getTime() + row.endedMs)).toISOString();
}

/** Reads what the account's page and its timeline's pages need. */
async function accountState(
  tx: TenantTx,
  viewer: AccountViewer,
  id: string,
): Promise<AccountState | null> {
  const found = await accountRecords(tx, viewer, id);
  if (!found) return null;
  const { crmEntities, crmEntityChanges, proposals, sessions, utterances } = schema;
  const records = new Map(found.records.map((row) => [row.id.toLowerCase(), row]));
  const ids = [...records.keys()];
  const recordSet = new Set(ids);
  const mine = and(
    eq(sessions.workspaceId, viewer.workspaceId),
    eq(sessions.userId, viewer.userId),
  );

  // The debriefs that may belong: recorded on one of the records, or with a proposal that may
  // target one. The rule (./membership.ts) then decides, turn by turn.
  const crossing = await tx
    .selectDistinct({ sessionId: proposals.sessionId })
    .from(proposals)
    .where(
      and(
        eq(proposals.workspaceId, viewer.workspaceId),
        notInArray(proposals.status, ["superseded", "rejected"]),
        inArray(proposals.sessionId, tx.select({ id: sessions.id }).from(sessions).where(mine)),
        or(
          inArray(proposals.targetEntityId, ids),
          inArray(sql<string>`${proposals.target} ->> 'entityId'`, ids),
          inArray(sql<string>`${proposals.target} -> 'company' ->> 'entityId'`, ids),
          inArray(sql<string>`${proposals.review} -> 'target' ->> 'entityId'`, ids),
        ),
      ),
    );
  const sessionRows = await tx
    .select({
      id: sessions.id,
      startedAt: sessions.startedAt,
      focusEntityId: sessions.focusEntityId,
      recap: sessions.recap,
    })
    .from(sessions)
    .where(
      and(
        mine,
        or(
          inArray(sessions.focusEntityId, ids),
          crossing.length > 0
            ? inArray(
                sessions.id,
                crossing.map((row) => row.sessionId),
              )
            : undefined,
        ),
      ),
    );
  const sessionIds = sessionRows.map((row) => row.id);
  const turnRows =
    sessionIds.length === 0
      ? []
      : await tx
          .select({
            id: utterances.id,
            sessionId: utterances.sessionId,
            seq: utterances.seq,
            ts: utterances.ts,
            text: utterances.text,
            endedMs: utterances.endedMs,
          })
          .from(utterances)
          .where(and(inArray(utterances.sessionId, sessionIds), eq(utterances.witness, "biased")))
          .orderBy(asc(utterances.seq));
  const proposalRows =
    sessionIds.length === 0
      ? []
      : await tx
          .select()
          .from(proposals)
          .where(inArray(proposals.sessionId, sessionIds))
          .orderBy(asc(proposals.seq), asc(proposals.id));

  const members: MemberSession[] = [];
  for (const row of sessionRows) {
    const all: Turn[] = turnRows
      .filter((turn) => turn.sessionId === row.id)
      .map((turn) => ({
        id: turn.id,
        sessionId: row.id,
        seq: turn.seq,
        text: turn.text,
        recordedAt: recordedAt(turn, row.startedAt),
      }));
    const own = proposalRows.filter((proposal) => proposal.sessionId === row.id);
    const keep = new Set(memberTurns(row, all, own.map(memberProposal), recordSet));
    const turns = all.filter((turn) => keep.has(turn.id));
    if (turns.length === 0) continue;
    members.push({
      sessionId: row.id,
      startedAt: row.startedAt.toISOString(),
      focusEntityId: row.focusEntityId,
      focused: focusedOn(row.focusEntityId, recordSet),
      recap: row.recap,
      turns,
      proposals: own,
    });
  }
  members.sort(newestFirst);

  // The names of records outside the account that its debriefs mention.
  const outside = new Set<string>();
  for (const session of members) {
    if (session.focusEntityId && !records.has(session.focusEntityId)) {
      outside.add(session.focusEntityId);
    }
    for (const row of session.proposals) {
      const record = recordTarget(memberProposal(row));
      if (record && !records.has(record)) outside.add(record);
    }
  }
  const nameRows =
    outside.size === 0
      ? []
      : await tx
          .select({ id: crmEntities.id, name: crmEntities.name })
          .from(crmEntities)
          .where(
            and(
              eq(crmEntities.workspaceId, viewer.workspaceId),
              inArray(crmEntities.id, [...outside]),
            ),
          );

  // A stage's old and new values in its CRM's words, before provenance compares them with the
  // rep's: an approved "proposal" matches Attio's "Proposal", never its status's UUID.
  const stages = await stagesOf(tx, viewer.workspaceId);
  const changes: ChangeRow[] = (
    await tx
      .select({
        id: crmEntityChanges.id,
        entityId: crmEntityChanges.entityId,
        field: crmEntityChanges.field,
        old: crmEntityChanges.old,
        new: crmEntityChanges.new,
        changedAt: crmEntityChanges.changedAt,
        source: crmEntityChanges.source,
      })
      .from(crmEntityChanges)
      .where(
        and(
          eq(crmEntityChanges.workspaceId, viewer.workspaceId),
          inArray(crmEntityChanges.entityId, ids),
        ),
      )
      .orderBy(asc(crmEntityChanges.changedAt), asc(crmEntityChanges.id))
  ).map((row) => {
    const record = records.get(row.entityId);
    const value = (raw: unknown): FieldValue =>
      row.field === "stage" && record
        ? (dealStage(stages, record, raw)?.value ?? null)
        : scalar(raw);
    return {
      id: row.id,
      entityId: row.entityId,
      field: row.field,
      old: value(row.old),
      new: value(row.new),
      changedAt: row.changedAt.toISOString(),
      source: row.source,
    };
  });

  const approvals = approvalsOf(members);
  const byField = new Map<string, ChangeRow[]>();
  for (const change of changes) {
    const key = historyKey(change.entityId, change.field);
    byField.set(key, [...(byField.get(key) ?? []), change]);
  }
  const histories = new Map<string, FieldChangeView[]>();
  for (const [key, list] of byField) histories.set(key, fieldHistory(list, approvals));

  return {
    company: found.company,
    records,
    names: new Map(nameRows.map((row) => [row.id, row.name])),
    sessions: members,
    changes,
    histories,
    stages,
  };
}

/** The recap's headline, for a debrief whose recap was written. */
function headlineOf(recap: unknown): string | null {
  if (recap === null || typeof recap !== "object") return null;
  const { outcome, sentences } = recap as Partial<SessionRecap>;
  if (outcome !== "created" || !Array.isArray(sentences)) return null;
  const headline = sentences.find((sentence) => sentence?.kind === "headline");
  return typeof headline?.text === "string" ? headline.text : null;
}

function nameOf(state: AccountState, id: string | null): string | null {
  if (id === null) return null;
  return state.records.get(id)?.name ?? state.names.get(id) ?? null;
}

/** A proposal as the timeline shows it: its fields in its type's order, as the card lists them. */
function timelineProposal(state: AccountState, row: ProposalRow): TimelineProposal {
  const type = row.type as ProposalTypeV2;
  const order = PROPOSAL_TYPE_FIELDS[type] ?? [];
  const rank = (name: string) => {
    const at = order.indexOf(name);
    return at < 0 ? order.length : at;
  };
  return {
    proposalId: row.id,
    type,
    status: row.status as ProposalStatus,
    record: nameOf(state, recordTarget(memberProposal(row))),
    fields: Object.entries(approvedFields(row))
      .filter(([, value]) => value !== null && value !== "")
      .sort(([a], [b]) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, value]) => ({ name, value })),
  };
}

/** A debrief as the timeline shows it: its account's turns, each with the proposals it made. */
function timelineDebrief(state: AccountState, session: MemberSession): TimelineDebrief {
  const shown = new Set(session.turns.map((turn) => turn.id.toLowerCase()));
  // Each proposal goes under the first shown turn its evidence quotes, once.
  const byTurn = new Map<string, TimelineProposal[]>();
  for (const row of session.proposals) {
    if (row.status === "superseded") continue;
    const turns = proposalTurns(memberProposal(row)).filter((id) => shown.has(id));
    const first = session.turns.find((turn) => turns.includes(turn.id.toLowerCase()));
    if (!first) continue;
    byTurn.set(first.id, [...(byTurn.get(first.id) ?? []), timelineProposal(state, row)]);
  }
  const turns: TimelineTurn[] = session.turns.map((turn) => ({
    id: turn.id,
    text: turn.text,
    recordedAt: turn.recordedAt,
    proposals: byTurn.get(turn.id) ?? [],
  }));
  return {
    sessionId: session.sessionId,
    startedAt: session.startedAt,
    focused: session.focused,
    focus: session.focused ? null : nameOf(state, session.focusEntityId),
    headline: session.focused ? headlineOf(session.recap) : null,
    turns,
  };
}

/** Every change to the account's records, as the timeline shows them, oldest first. */
function timelineChanges(state: AccountState): TimelineChange[] {
  const views = new Map<string, FieldChangeView>();
  for (const list of state.histories.values()) for (const view of list) views.set(view.id, view);
  return state.changes.flatMap((change) => {
    const record = state.records.get(change.entityId);
    const view = views.get(change.id);
    if (!record || !view) return [];
    const kind = record.kind as TimelineChange["entityKind"];
    return [
      {
        id: change.id,
        entityId: change.entityId,
        entityName: record.name,
        entityKind: kind,
        field: change.field,
        old: change.old,
        new: change.new,
        changedAt: change.changedAt,
        currency: text(record.properties.currency),
        provenance: view.provenance,
      },
    ];
  });
}

/** One page of the timeline: `before` is the previous page's cursor, or none for the first. */
function timelinePage(state: AccountState, before: string | null | undefined): TimelinePage {
  const plan = planPage(state.sessions, before);
  const page = new Set(plan.sessions.map((key) => key.sessionId));
  const debriefs = state.sessions
    .filter((session) => page.has(session.sessionId))
    .map((session) => timelineDebrief(state, session));
  return { items: interleave(debriefs, timelineChanges(state), plan), older: plan.older };
}

/** The account's turns as the reader's sources, oldest first: the newest `ACCOUNT_TURN_LIMIT`. */
function sourcesOf(state: AccountState): TimelineSource[] {
  const sources: TimelineSource[] = [];
  for (const session of state.sessions) {
    for (const turn of session.turns) {
      sources.push({
        id: turn.id,
        accountId: state.company.id,
        sessionId: session.sessionId,
        utteranceId: turn.id,
        recordedAt: turn.recordedAt,
        text: turn.text,
      });
    }
  }
  sources.sort((a, b) =>
    a.recordedAt !== b.recordedAt
      ? a.recordedAt < b.recordedAt
        ? -1
        : 1
      : a.id < b.id
        ? -1
        : a.id > b.id
          ? 1
          : 0,
  );
  return sources.slice(-ACCOUNT_TURN_LIMIT);
}

function headerOf(state: AccountState): AccountHeader {
  const { company } = state;
  const deals: AccountDeal[] = [...state.records.values()]
    .filter((row) => row.kind === "deal")
    .map((row) => {
      const stage = dealStage(state.stages, row);
      return {
        row,
        stage: stage?.value ?? null,
        closed: stage?.closed ?? false,
        closeDate: text(row.properties.closeDate),
        name: row.name,
      };
    })
    .sort(dealOrder)
    .map(({ row, stage, closed }) => ({
      id: row.id,
      name: row.name,
      open: !closed,
      currency: text(row.properties.currency),
      fields: DEAL_FIELDS.map((field) => {
        const value = field === "stage" ? stage : scalar(row.properties[field]);
        const history = state.histories.get(historyKey(row.id, field)) ?? [];
        return { field, value, provenance: currentProvenance(field, value, history), history };
      }),
    }));
  return {
    id: company.id,
    name: company.name,
    domain: text(company.properties.domain),
    industry: text(company.properties.industry),
    city: text(company.properties.city),
    deals,
  };
}

/** The domain of an email address, never the address. */
function emailDomain(email: unknown): string | null {
  if (typeof email !== "string") return null;
  const at = email.lastIndexOf("@");
  const domain =
    at < 0
      ? ""
      : email
          .slice(at + 1)
          .trim()
          .toLowerCase();
  return domain === "" ? null : domain;
}

function peopleOf(state: AccountState): AccountPerson[] {
  return [...state.records.values()]
    .filter((row) => row.kind === "contact")
    .map((row) => ({
      id: row.id,
      name: row.name,
      title: text(row.properties.title),
      emailDomain: emailDomain(row.properties.email),
    }));
}

/**
 * /accounts/[id]: the company's header, people, the timeline's first page (or the page after
 * `before`), and every turn in the account for the reader, answering as of `now`, or of the newest
 * turn if that's later (a sample's call times can run past today). Null when the workspace holds
 * no such company: the page is a 404.
 */
export async function loadAccount(
  tx: TenantTx,
  viewer: AccountViewer,
  id: string,
  options: { readonly now: Date; readonly before?: string | null },
): Promise<AccountView | null> {
  const state = await accountState(tx, viewer, id);
  if (!state) return null;
  const sources = sourcesOf(state);
  const newest = sources.at(-1)?.recordedAt;
  const now = options.now.toISOString();
  return {
    account: headerOf(state),
    people: peopleOf(state),
    timeline: timelinePage(state, options.before),
    sources,
    asOf: newest && newest > now ? newest : now,
    loadedAt: now,
  };
}

/** A page of the account's timeline, for "Load older"; null when there's no such company. */
export async function loadAccountTimeline(
  tx: TenantTx,
  viewer: AccountViewer,
  id: string,
  before: string | null,
): Promise<TimelinePage | null> {
  const state = await accountState(tx, viewer, id);
  return state ? timelinePage(state, before) : null;
}

/**
 * The account's turns recorded by `asOf`, as the reader's sources (`id` and `utteranceId` are the
 * utterance's id), oldest first; null when there's no such company.
 */
export async function accountTurns(
  tx: TenantTx,
  viewer: AccountViewer,
  id: string,
  asOf: string,
): Promise<TimelineSource[] | null> {
  const state = await accountState(tx, viewer, id);
  if (!state) return null;
  const until = Date.parse(asOf);
  return sourcesOf(state).filter((source) => Date.parse(source.recordedAt) <= until);
}
