// The records a card without one can be given: which kinds its type takes, the few worth offering
// first, and the search over the rest. Pure, so the tray (over its session's records) and the
// inbox's route (over the mirror) order and match them the same way.
import type { EntityKind, ProposalTypeV2 } from "@earshot/core";
import { foldText } from "../accounts/search";
import { MAX_CHOICES } from "./keys";
import type { InboxEntity, InboxProposal, InboxSession } from "./types";

/**
 * The record kinds each proposal type can take: `TARGET_KINDS` in @earshot/agent/link-context,
 * restated so the card doesn't load the linker (test/inbox-records.test.ts holds them equal).
 */
export const RECORD_KINDS: Readonly<Record<ProposalTypeV2, readonly EntityKind[]>> = {
  note: ["company", "contact", "deal"],
  task: ["company", "contact", "deal"],
  contact: ["contact"],
  deal_update: ["deal"],
  commitment: ["company", "contact", "deal"],
  meeting: ["company", "contact", "deal"],
};

/** The most records one search answers. */
export const RECORD_SEARCH_LIMIT = 20;

/** A record to pick, with what tells it from another of the same name. */
export interface RecordOption {
  readonly id: string;
  readonly name: string;
  /** "Contact · Meridian Robotics", "Account". */
  readonly detail: string;
}

/** What a search needs of a record: the inbox's and the tray's `InboxEntity`, or a mirror row. */
export type RecordRow = Pick<InboxEntity, "id" | "kind" | "name" | "accountId">;

/** Finds records for one card; null when the search failed. */
export type RecordSource = (
  request: { readonly sessionId: string; readonly type: ProposalTypeV2; readonly query: string },
  signal: AbortSignal,
) => Promise<readonly RecordOption[] | null>;

const KIND_WORDS: Readonly<Record<EntityKind, string>> = {
  company: "Account",
  contact: "Contact",
  deal: "Deal",
};

function optionOf(row: RecordRow, nameOf: (id: string) => string | undefined): RecordOption {
  const account =
    row.kind !== "company" && row.accountId !== null ? nameOf(row.accountId) : undefined;
  return {
    id: row.id,
    name: row.name,
    detail: account ? `${KIND_WORDS[row.kind]} · ${account}` : KIND_WORDS[row.kind],
  };
}

/**
 * The records of `rows` a card of `type` can take that hold every word of `query`, in their name or
 * their account's: names that start with it first, then names that hold it, then the rest, each in
 * the rows' order with the open account's own before others'.
 */
export function searchRecords(
  rows: readonly RecordRow[],
  type: ProposalTypeV2,
  query: string,
  focusEntityId: string | null,
): readonly RecordOption[] {
  const names = new Map(rows.map((row) => [row.id, row.name]));
  const folded = foldText(query);
  const words = folded.split(" ").filter(Boolean);
  // Something typed that folds to nothing ("—") matches nothing, rather than everything.
  if (words.length === 0 && query.trim() !== "") return [];
  const kinds = RECORD_KINDS[type];
  const seen = new Set<string>();
  const matches: { row: RecordRow; rank: number }[] = [];
  for (const row of rows) {
    if (seen.has(row.id) || !kinds.includes(row.kind)) continue;
    seen.add(row.id);
    const name = foldText(row.name);
    const account =
      row.accountId === null || row.accountId === row.id
        ? ""
        : foldText(names.get(row.accountId) ?? "");
    if (!words.every((word) => name.includes(word) || account.includes(word))) continue;
    const held = name.startsWith(folded) ? 0 : words.every((word) => name.includes(word)) ? 2 : 4;
    const own = focusEntityId !== null && row.accountId === focusEntityId ? 0 : 1;
    matches.push({ row, rank: held + own });
  }
  return matches
    .sort((a, b) => a.rank - b.rank)
    .slice(0, RECORD_SEARCH_LIMIT)
    .map(({ row }) => optionOf(row, (id) => names.get(id)));
}

/**
 * The records offered on a card without one, at most four, likeliest first: any the linker weighed,
 * the ones the debrief's other cards are about and their accounts, then the account the debrief was
 * started with and its people and deals. Only what the page holds; the search finds the rest.
 */
export function suggestedRecords(
  proposal: InboxProposal,
  session: Pick<InboxSession, "focusEntityId" | "proposals">,
  entities: Readonly<Record<string, InboxEntity>>,
): readonly RecordOption[] {
  const kinds = RECORD_KINDS[proposal.type];
  const picked = new Map<string, InboxEntity>();
  const add = (id: string | null | undefined) => {
    const entity = id ? entities[id] : undefined;
    if (entity && kinds.includes(entity.kind)) picked.set(entity.id, entity);
  };
  for (const candidate of proposal.target.candidates) add(candidate.entityId);
  const linked = session.proposals.flatMap(({ proposalId, status, target }) =>
    proposalId !== proposal.proposalId &&
    status !== "superseded" &&
    status !== "rejected" &&
    target.decision === "linked" &&
    target.entityId !== null
      ? [target.entityId]
      : [],
  );
  for (const id of linked) add(id);
  const accounts = new Set(
    [session.focusEntityId, ...linked.map((id) => entities[id]?.accountId)].filter(
      (id): id is string => typeof id === "string",
    ),
  );
  for (const id of accounts) add(id);
  if (picked.size < MAX_CHOICES) {
    for (const entity of Object.values(entities)) {
      if (entity.accountId !== null && accounts.has(entity.accountId)) add(entity.id);
    }
  }
  return [...picked.values()]
    .slice(0, MAX_CHOICES)
    .map((entity) => optionOf(entity, (id) => entities[id]?.name));
}

/** The tray's source: the records its session carries, which are the ones a pick can link. */
export function localRecordSource(
  entities: Readonly<Record<string, InboxEntity>>,
  focusEntityId: string | null,
): RecordSource {
  const rows = Object.values(entities);
  return async ({ type, query }) => searchRecords(rows, type, query, focusEntityId);
}

function isOption(value: unknown): value is RecordOption {
  if (value === null || typeof value !== "object") return false;
  const option = value as Record<string, unknown>;
  return (
    typeof option.id === "string" &&
    typeof option.name === "string" &&
    typeof option.detail === "string"
  );
}

/** The inbox's source: `GET /api/inbox/records`, over the rows a correction reads. */
export const fetchRecords: RecordSource = async ({ sessionId, type, query }, signal) => {
  const params = new URLSearchParams({ session: sessionId, type, q: query });
  const response = await fetch(`/api/inbox/records?${params}`, {
    headers: { accept: "application/json" },
    credentials: "same-origin",
    cache: "no-store",
    signal,
  });
  if (!response.ok) return null;
  const body = (await response.json()) as { records?: unknown };
  return Array.isArray(body.records) && body.records.every(isOption) ? body.records : null;
};
