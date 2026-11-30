// Sealed debriefs with approvals, for the outbox's tests (Phase 6 WP3): session logs as SessionDO
// and the flush would have stored them, each proposal approved by a person in the tray before the
// seal (so the seal makes their jobs), and the records they write to, in MemoryCrm and its mirror
// rows. The workerd tests, the chaos test, and the outbox's own tests build their worlds from these.
// Worker-safe: no Node APIs and no Vitest.
import type {
  FieldEdit,
  FieldValue,
  ProposalReviewedV3,
  ProposalTypeV2,
  SeenField,
} from "@earshot/core";
import type { EventDraft } from "@earshot/events";
import type { MirrorRow, SyncConnection, SyncParams } from "../outbox/io";
import { defaultMapping } from "../plan/mapping";
import type { MemoryCrm } from "./memory-crm";
import { MEMORY_CRM_API, MEMORY_STAGES, MemoryCrm as MemoryCrmClass } from "./memory-crm";
import type { MemorySyncWorld } from "./memory-sync";

/** A record a fixture proposal names: one of the mirror's, or a new one the rep named. */
export type FixtureTarget =
  | {
      readonly entityId: string;
      readonly kind: "company" | "contact" | "deal";
      readonly name: string;
      /** The record's values as the mirror holds them, which the card showed. */
      readonly seen?: Readonly<Record<string, FieldValue>>;
    }
  | {
      readonly new: "company" | "contact" | "deal";
      readonly words: string;
      readonly company?: { readonly entityId: string; readonly name: string };
    };

/** A record of the mirror a fixture proposal names. */
export type LinkedTarget = Extract<FixtureTarget, { readonly entityId: string }>;

/** A proposal in a fixture debrief, and how the rep reviewed it. */
export interface FixtureProposal {
  readonly proposalId: string;
  readonly reviewId: string;
  readonly type: ProposalTypeV2;
  readonly fields: Readonly<Record<string, FieldValue>>;
  readonly target: FixtureTarget;
  /** Approved by default; an edit with `editDiff`; null leaves it unreviewed. */
  readonly decision?: "approved" | "edited" | "rejected" | null;
  readonly editDiff?: Readonly<Record<string, FieldEdit>>;
}

/** A debrief: its session, its rep, when it ran, and its proposals. */
export interface FixtureDebrief {
  readonly sessionId: string;
  readonly userId: string;
  /** When the debrief started; its reviews come 2 minutes later, and its seal 1 more. */
  readonly startedAt: Date;
  readonly proposals: readonly FixtureProposal[];
  readonly timeZone?: string | null;
  /** Who sealed it: `SessionDO` (default), or a sample session's import. */
  readonly sealedBy?: "session" | "import";
}

/** How long after `syncEligibleAt`'s review an approval may sync: the undo window (30 s). */
export const UNDO_WINDOW_MS = 30_000;

const UTTERANCE =
  "Fixture debrief: what the rep said about the accounts, with words for each span.";

/** A rep's sign-in, as a person's review records it. */
function byRep(userId: string, at: Date) {
  return {
    userId,
    auth: {
      method: "passkey" as const,
      signedInAt: new Date(at.getTime() - 3_600_000).toISOString(),
    },
  };
}

/** What a card showed for a proposal: its proposed values, beside the mirror's for a linked update. */
export function seenFields(proposal: FixtureProposal): Record<string, SeenField> {
  const seen = "entityId" in proposal.target ? (proposal.target.seen ?? {}) : {};
  return Object.fromEntries(
    Object.entries(proposal.fields).map(([name, value]) => [
      name,
      { proposed: value, ...(name in seen ? { base: seen[name] ?? null } : {}) },
    ]),
  );
}

/** A person's approval (or edit) of a fixture proposal at `at`, eligible to sync 30 s later. */
export function approvalPayload(
  proposal: FixtureProposal,
  userId: string,
  at: Date,
  options: { readonly surface?: "tray" | "inbox"; readonly reviewId?: string } = {},
): ProposalReviewedV3 {
  const edited = proposal.decision === "edited";
  const decision = proposal.decision ?? "approved";
  const decides = decision === "approved" || decision === "edited";
  const linked = "entityId" in proposal.target ? proposal.target.entityId : null;
  return {
    reviewId: options.reviewId ?? proposal.reviewId,
    proposalId: proposal.proposalId,
    decision: decision === null ? "approved" : decision,
    target: null,
    ...(edited ? { editDiff: { ...(proposal.editDiff ?? {}) } } : {}),
    mode: "single",
    batchId: null,
    policy: null,
    undoes: null,
    reason: null,
    seen: {
      tier: "none",
      fields: seenFields(proposal),
      target: { entityId: linked, offered: [linked] },
      relinked: null,
      clip: "none",
    },
    timing: { decisionMs: 1_200, handlingMs: 1_500 },
    input: "keyboard",
    surface: options.surface ?? "tray",
    syncEligibleAt: decides ? new Date(at.getTime() + UNDO_WINDOW_MS).toISOString() : null,
    by: byRep(userId, at),
  };
}

/** A person's undo of `undoes` on a proposal, from the inbox. */
export function undoPayload(
  proposalId: string,
  undoes: string,
  reviewId: string,
  userId: string,
  at: Date,
  fields: Readonly<Record<string, FieldValue>> = {},
): ProposalReviewedV3 {
  return {
    reviewId,
    proposalId,
    decision: "reopened",
    target: null,
    mode: "single",
    batchId: null,
    policy: null,
    undoes,
    reason: "undo",
    seen: {
      tier: "none",
      fields: Object.fromEntries(
        Object.entries(fields).map(([name, value]) => [name, { proposed: value }]),
      ),
      target: null,
      relinked: null,
      clip: "none",
    },
    timing: { decisionMs: 700, handlingMs: 900 },
    input: "keyboard",
    surface: "inbox",
    syncEligibleAt: null,
    by: byRep(userId, at),
  };
}

/** A proposal's `proposal.created` v2 payload, its evidence in the debrief's one utterance. */
function createdPayload(proposal: FixtureProposal, utteranceId: string): Record<string, unknown> {
  const evidence = { utteranceId, span: [0, 8], audioMs: [1_000, 2_200], confidence: 0.93 };
  const mention = (quote: string) => ({ quote, evidence });
  const target =
    "entityId" in proposal.target
      ? {
          decision: "linked",
          entityId: proposal.target.entityId,
          kind: proposal.target.kind,
          basis: "exact",
          p: 0.97,
          mention: mention(proposal.target.name),
          company: null,
          candidates: [{ entityId: proposal.target.entityId, p: 0.97 }],
        }
      : {
          decision: "new",
          entityId: null,
          kind: proposal.target.new,
          basis: null,
          p: 0.9,
          mention: mention(proposal.target.words),
          company: proposal.target.company
            ? {
                ...mention(proposal.target.company.name),
                entityId: proposal.target.company.entityId,
              }
            : null,
          candidates: [{ entityId: null, p: 0.9 }],
        };
  return {
    proposalId: proposal.proposalId,
    type: proposal.type,
    target,
    fields: Object.fromEntries(
      Object.entries(proposal.fields).map(([name, value]) => [name, { value, evidence }]),
    ),
    riskFlags: [],
    supersedes: null,
    linker: "linker.v1",
  };
}

/**
 * A sealed debrief's log: the start (v2, with the rep's zone), one utterance, the proposals, the
 * rep's reviews in the tray 2 minutes in, the end, and the seal a minute later. Ids from `newId`.
 */
export function debriefDrafts(debrief: FixtureDebrief, newId: () => string): EventDraft[] {
  const t0 = debrief.startedAt.getTime();
  const at = (ms: number) => new Date(t0 + ms).toISOString();
  const utteranceId = newId();
  const drafts: EventDraft[] = [
    {
      id: newId(),
      ts: at(0),
      type: "session.started",
      schemaVersion: 2,
      payload: {
        mode: "debrief",
        engine: "cascaded",
        providers: { speechToText: { provider: "deepgram", model: "nova-3" } },
        startedAt: at(0),
        timeZone: debrief.timeZone === undefined ? "America/Chicago" : debrief.timeZone,
      },
    },
    {
      id: newId(),
      ts: at(1_000),
      type: "utterance.final",
      schemaVersion: 2,
      payload: {
        utteranceId,
        text: UTTERANCE,
        confidence: 0.92,
        startMs: 0,
        endMs: 4_000,
        witness: "biased",
      },
    },
    ...debrief.proposals.map((proposal) => ({
      id: newId(),
      ts: at(5_000),
      type: "proposal.created",
      schemaVersion: 2,
      payload: createdPayload(proposal, utteranceId),
    })),
  ];
  const reviewedAt = new Date(t0 + 120_000);
  for (const proposal of debrief.proposals) {
    if (proposal.decision === null) continue;
    drafts.push({
      id: newId(),
      ts: reviewedAt.toISOString(),
      type: "proposal.reviewed",
      schemaVersion: 3,
      payload: { ...approvalPayload(proposal, debrief.userId, reviewedAt) } as Record<
        string,
        unknown
      >,
    });
  }
  drafts.push(
    {
      id: newId(),
      ts: at(130_000),
      type: "session.ended",
      schemaVersion: 1,
      payload: { endedAt: at(130_000), costUsd: 0.004 },
    },
    {
      id: newId(),
      ts: at(190_000),
      type: "session.sealed",
      schemaVersion: 1,
      payload: { sealedAt: at(190_000), by: debrief.sealedBy ?? "session" },
    },
  );
  return drafts;
}

/**
 * The connection a MemoryCrm stands behind, with its schema and a default mapping (WP5's shape).
 * The schema is read from a twin with the same options and no faults or limits, so a chaos run's
 * setup can't fail.
 */
export async function memoryConnection(crm: MemoryCrm, id: string): Promise<SyncConnection> {
  const context = crm.context();
  const twin = new MemoryCrmClass({
    provider: crm.provider,
    idempotency: crm.capabilities.idempotency,
    associations: crm.capabilities.associations,
    owners: crm.capabilities.owners,
    meetings: crm.capabilities.objects.meeting,
  });
  const schema = await twin.schema(twin.context());
  return {
    id,
    provider: crm.provider,
    status: "active",
    accountId: context.connection.accountId,
    apiBase: MEMORY_CRM_API,
    schema,
    mapping: {
      version: 1,
      sha256: "0".repeat(64),
      mapping: defaultMapping(schema, crm.capabilities),
    },
  };
}

/** A workspace's records in MemoryCrm, with their mirror rows. */
export interface MemoryAccounts {
  readonly company: LinkedTarget;
  readonly contact: LinkedTarget;
  readonly deal: LinkedTarget;
  readonly rows: readonly MirrorRow[];
}

/**
 * Makes a company, a contact, and a deal in MemoryCrm as a CRM user would, and the mirror rows
 * that hold them for `connectionId`, each with the values a card shows.
 */
export async function memoryAccounts(
  crm: MemoryCrm,
  connectionId: string,
  n: number,
  newId: () => string,
): Promise<MemoryAccounts> {
  const harness = crm.harness();
  // The default stages: the harness makes records outside the API, its faults, and its limits.
  const stage = MEMORY_STAGES[0];
  if (!stage) throw new Error("MemoryCrm has no stages");
  const company = await harness.make({ object: "company", name: `Acme ${n} Holdings` });
  const contact = await harness.make({
    object: "contact",
    name: `Dana Lee ${n}`,
    title: "Director of Operations",
    email: `dana.${n}@acme-${n}.test`,
    phone: "555-0100",
    company: company.ref,
  });
  const deal = await harness.make({
    object: "deal",
    name: `Acme ${n} expansion`,
    stage,
    amount: 30_000,
    closeDate: "2026-12-31",
    company: company.ref,
  });
  const row = (
    made: typeof company,
    kind: "company" | "contact" | "deal",
    name: string,
  ): MirrorRow & { seen: Readonly<Record<string, FieldValue>> } => ({
    entityId: newId(),
    connectionId,
    kind,
    externalId: made.ref.id,
    name,
    properties: { ...made.seen, ...(made.ref.url ? { url: made.ref.url } : {}) },
    seen: made.seen,
  });
  const rows = [
    row(company, "company", `Acme ${n} Holdings`),
    row(contact, "contact", `Dana Lee ${n}`),
    row(deal, "deal", `Acme ${n} expansion`),
  ];
  const [c, p, d] = rows as [(typeof rows)[number], (typeof rows)[number], (typeof rows)[number]];
  const target = (r: typeof c) => ({
    entityId: r.entityId,
    kind: r.kind,
    name: r.name,
    seen: r.seen,
  });
  return {
    company: target(c),
    contact: target(p),
    deal: target(d),
    rows: rows.map(({ seen: _seen, ...rest }) => rest),
  };
}

/** The proposal kinds a scenario cycles through, each against the workspace's records or a new one. */
export const SCENARIO_KINDS = [
  "note.linked",
  "task.linked",
  "contact.linked",
  "deal_update.linked",
  "contact.new",
  "meeting.linked",
  "note.new",
] as const;
export type ScenarioKind = (typeof SCENARIO_KINDS)[number];

/** A fixture proposal of a kind, against `accounts`, unique by `n` (emails included). */
export function scenarioProposal(
  kind: ScenarioKind,
  accounts: Pick<MemoryAccounts, "company" | "contact" | "deal">,
  n: number,
  newId: () => string,
): FixtureProposal {
  const ids = { proposalId: newId(), reviewId: newId() };
  switch (kind) {
    case "note.linked":
      return {
        ...ids,
        type: "note",
        fields: { body: `Security review first (${n}).` },
        target: accounts.deal,
      };
    case "task.linked":
      return {
        ...ids,
        type: "task",
        fields: { title: `Send the revised pricing ${n}`, dueDate: "2026-12-04" },
        target: accounts.contact,
      };
    case "contact.linked":
      return {
        ...ids,
        type: "contact",
        fields: {
          name: accounts.contact.name,
          title: "Chief Operating Officer",
          email: `dana.updated.${n}@acme.test`,
          phone: "555-0177",
        },
        target: accounts.contact,
      };
    case "deal_update.linked":
      return {
        ...ids,
        type: "deal_update",
        fields: { stage: "Proposal", amount: 48_000 + n, closeDate: "2026-12-15" },
        target: accounts.deal,
      };
    case "contact.new":
      return {
        ...ids,
        type: "contact",
        fields: {
          name: `Priya Raman ${n}`,
          title: "VP of Operations",
          email: `priya.${n}@northwind.test`,
        },
        target: { new: "contact", words: `Priya Raman ${n}` },
      };
    case "meeting.linked":
      return {
        ...ids,
        type: "meeting",
        fields: {
          title: "Security review",
          date: "2026-12-03",
          time: "14:30",
          attendees: "Dana and their CISO",
        },
        target: accounts.company,
      };
    case "note.new":
      return {
        ...ids,
        type: "note",
        fields: { body: `Northwind wants a pilot (${n}).` },
        target: { new: "company", words: `Northwind Foods ${n}` },
      };
  }
}

/** Seeds a sealed debrief into a memory world, and makes the jobs its seal owes, as the flush does. */
export async function seedDebrief(
  world: MemorySyncWorld,
  workspaceId: string,
  debrief: FixtureDebrief,
): Promise<readonly SyncParams[]> {
  world.workspace(workspaceId);
  world.addSession(
    workspaceId,
    debrief.sessionId,
    debrief.userId,
    debriefDrafts(debrief, () => world.newId()),
  );
  return world.sealJobs({ userId: debrief.userId, workspaceId }, debrief.sessionId);
}
