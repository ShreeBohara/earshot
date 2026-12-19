// The record a proposal is about (docs/adr/0058), shared by the account pages, which decide with it
// which debriefs and turns belong to an account (apps/web/lib/accounts/membership.ts), and by the
// commitment ledger's projection (@earshot/db), which files each commitment on its record with it
// (docs/adr/0059). One rule, so an account's page and its commitments agree.
//
// A proposal targets the record the reviewer chose, else the record the linker linked; a new
// record (a contact the rep met), or a record still in question (the second witness's "which
// one?"), targets the company the linker put it at, if any. A proposal another replaced
// (`superseded`) targets nothing, and neither does one the rep rejected: a rejection says the
// proposal is wrong, and a wrong account is the commonest reason.
import type { ProposalStatus } from "./projections";

/** What the rule reads of a proposal: its status, the linker's targets, and its latest review. */
export interface TargetedProposal {
  readonly status: ProposalStatus;
  readonly target: {
    readonly entityId: string | null;
    readonly company?: { readonly entityId: string | null } | null;
  };
  /** The latest review's chosen record, if it chose one (a null id is a new record). */
  readonly review: { readonly target: { readonly entityId: string | null } | null } | null;
}

/**
 * The record a proposal is about: the reviewer's choice, else the linker's; null for a new record
 * or none. In lower case. Its status doesn't matter here.
 */
export function recordTarget(proposal: Pick<TargetedProposal, "target" | "review">): string | null {
  const chosen = proposal.review?.target;
  const id = chosen ? chosen.entityId : proposal.target.entityId;
  return id === null ? null : id.toLowerCase();
}

/** The record a proposal targets, by the rule; null for none. Ids compare in lower case. */
export function proposalTarget(proposal: TargetedProposal): string | null {
  if (proposal.status === "superseded" || proposal.status === "rejected") return null;
  const company = proposal.target.company?.entityId ?? null;
  return recordTarget(proposal) ?? (company === null ? null : company.toLowerCase());
}
