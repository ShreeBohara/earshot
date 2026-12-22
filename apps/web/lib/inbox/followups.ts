// Which follow-up questions still need an answer (ADR-0038, ADR-0064). SessionDO asks about each
// turn's cards alone, so it asks "What's the amount?" about a stage even when another card of the
// debrief carries that deal's amount, said a sentence later or earlier. The question is hidden here,
// from the cards as they stand, rather than closed in the log: it comes back if that card is
// rejected, and debriefs recorded before this need no change.
import type { FollowupView } from "@earshot/events";
import type { InboxProposal } from "./types";

/** A card still waiting, or accepted: its values are on their way to the CRM, or there. */
function stands(proposal: InboxProposal): boolean {
  return proposal.status !== "rejected" && proposal.status !== "superseded";
}

/** The CRM record a card writes to: the reviewer's choice, else the linker's. Null for a new one. */
function recordOf(proposal: InboxProposal): string | null {
  if (proposal.review?.target) return proposal.review.target.entityId;
  return proposal.target.decision === "linked" ? proposal.target.entityId : null;
}

/** Whether a card gives the field a value, after the reviewer's edit: one can clear it. */
function carries(proposal: InboxProposal, field: string): boolean {
  const edits = proposal.review?.editDiff ?? {};
  const value = Object.hasOwn(edits, field)
    ? edits[field]?.after
    : Object.hasOwn(proposal.fields, field)
      ? proposal.fields[field]?.value
      : undefined;
  if (value === undefined || value === null) return false;
  return typeof value !== "string" || value.trim() !== "";
}

/**
 * Whether another of the debrief's cards already answers a question about `about`: a deal update
 * for the same deal, waiting or accepted, that carries the field asked for.
 *
 * Only a deal's amount can be answered this way, since it belongs to the deal. A due date or a
 * meeting's date belongs to the task or meeting asked about: another one's date is no answer.
 */
export function answeredByAnotherCard(
  question: Pick<FollowupView, "rule" | "field">,
  about: InboxProposal,
  proposals: readonly InboxProposal[],
): boolean {
  if (question.rule !== "deal_amount") return false;
  const deal = recordOf(about);
  if (deal === null) return false;
  return proposals.some(
    (other) =>
      other.proposalId !== about.proposalId &&
      other.type === "deal_update" &&
      stands(other) &&
      recordOf(other) === deal &&
      carries(other, question.field),
  );
}

/**
 * The questions still open about each of a debrief's cards, by proposal id. `closed` are the ones
 * this page just skipped. The one being answered (`answering`) stays, so typed words aren't lost.
 */
export function openFollowups(
  proposals: readonly InboxProposal[],
  { closed, answering }: { closed: ReadonlySet<string>; answering: string | null },
): Map<string, FollowupView[]> {
  const open = new Map<string, FollowupView[]>();
  for (const proposal of proposals) {
    const left = proposal.followups.filter(
      (question) =>
        question.status === "open" &&
        !closed.has(question.questionId) &&
        (question.questionId === answering ||
          !answeredByAnotherCard(question, proposal, proposals)),
    );
    if (left.length > 0) open.set(proposal.proposalId, left);
  }
  return open;
}
