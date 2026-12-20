// Which turns belong to an account (Phase 7 WP3; docs/adr/0058). Pure: the loader (./load.ts)
// reads the rows and asks these, so the list, the page, and the reader agree on one rule.
//
// THE RULE. An account is a company and its records: the company itself, and the contacts and
// deals whose `companyId` names it on the same connection. A turn is one of the viewer's final
// utterances (the biased witness's, as the inbox quotes them; a typed correction is a turn too).
//
//   A turn belongs to the account when its session's focus is the company or one of its deals or
//   contacts. A turn in a session focused elsewhere (or on nothing) belongs only if that turn made
//   a proposal targeting the company, its deals or its contacts.
//
// A proposal was made by the turn whose words its evidence quotes: any field's evidence, or the
// words that named its record or its company. It targets the record the reviewer chose, else the
// record the linker linked; a new record (a contact the rep met), or a record still in question
// (the second witness's "which one?"), targets the company the linker put it at, if any. A
// proposal another replaced (`superseded`) targets nothing, and neither does one the rep rejected:
// a rejection says the proposal is wrong, and a wrong account is the commonest reason. A debrief
// belongs to the account when any of its turns does, and shows only those turns.
import type { ProposalStatus } from "@earshot/events";

/** What the rule reads of a proposal: its status, its targets, and its evidence. */
export interface MemberProposal {
  readonly status: ProposalStatus;
  readonly target: {
    readonly entityId: string | null;
    readonly mention?: { readonly evidence: { readonly utteranceId: string } } | null;
    readonly company?: {
      readonly entityId: string | null;
      readonly evidence: { readonly utteranceId: string };
    } | null;
  };
  /** The latest review's chosen record, if it chose one (a null id is a new record). */
  readonly review: { readonly target: { readonly entityId: string | null } | null } | null;
  readonly fields: Readonly<
    Record<string, { readonly evidence: { readonly utteranceId: string } }>
  >;
}

/**
 * The record a proposal is about: the reviewer's choice, else the linker's; null for a new record
 * or none. In lower case. Its status doesn't matter here.
 */
export function recordTarget(proposal: Pick<MemberProposal, "target" | "review">): string | null {
  const chosen = proposal.review?.target;
  const id = chosen ? chosen.entityId : proposal.target.entityId;
  return id === null ? null : id.toLowerCase();
}

/** The record a proposal targets, by the rule; null for none. Ids compare in lower case. */
export function proposalTarget(proposal: Pick<MemberProposal, "status" | "target" | "review">) {
  if (proposal.status === "superseded" || proposal.status === "rejected") return null;
  const company = proposal.target.company?.entityId ?? null;
  return recordTarget(proposal) ?? (company === null ? null : company.toLowerCase());
}

/** The turns that made a proposal: every utterance its evidence quotes, in lower case. */
export function proposalTurns(proposal: MemberProposal): string[] {
  const ids = new Set<string>();
  for (const field of Object.values(proposal.fields)) {
    ids.add(field.evidence.utteranceId.toLowerCase());
  }
  const { mention, company } = proposal.target;
  if (mention) ids.add(mention.evidence.utteranceId.toLowerCase());
  if (company) ids.add(company.evidence.utteranceId.toLowerCase());
  return [...ids];
}

/** Whether a session was recorded on the account: its focus is one of the account's records. */
export function focusedOn(
  focusEntityId: string | null,
  records: ReadonlySet<string>,
): focusEntityId is string {
  return focusEntityId !== null && records.has(focusEntityId.toLowerCase());
}

/**
 * The turns of one session that belong to the account, by the rule, in the session's order:
 * every turn when the session was recorded on the account, else the turns that made a proposal
 * targeting one of its records. `records` holds the account's record ids in lower case.
 */
export function memberTurns(
  session: { readonly focusEntityId: string | null },
  turns: readonly { readonly id: string }[],
  proposals: readonly MemberProposal[],
  records: ReadonlySet<string>,
): string[] {
  if (focusedOn(session.focusEntityId, records)) return turns.map((turn) => turn.id);
  const made = new Set<string>();
  for (const proposal of proposals) {
    const target = proposalTarget(proposal);
    if (target === null || !records.has(target)) continue;
    for (const id of proposalTurns(proposal)) made.add(id);
  }
  return turns.filter((turn) => made.has(turn.id.toLowerCase())).map((turn) => turn.id);
}

/** Whether a session belongs to the account at all: it has a member turn, by the same rule. */
export function sessionInAccount(
  session: { readonly focusEntityId: string | null },
  proposals: readonly Pick<MemberProposal, "status" | "target" | "review">[],
  records: ReadonlySet<string>,
): boolean {
  if (focusedOn(session.focusEntityId, records)) return true;
  // Every proposal's fields carry evidence from the turn that made it, so a proposal targeting
  // the account means one of the session's turns made it.
  return proposals.some((proposal) => {
    const target = proposalTarget(proposal);
    return target !== null && records.has(target);
  });
}
