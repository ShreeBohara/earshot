// How a proposal is compared with the one a script expects, for the understanding report and the live
// runs' scores. Apart from metrics.ts, whose imports reach the whole offline pipeline.
import type { ProposalTypeV2, TargetDecision } from "@earshot/core";
import { type ExpectedProposal, KEY_FIELDS } from "../schema";

/** What scoring reads of a proposal: a `FinalProposal`, or one read back from a session's events. */
export interface ComparableProposal {
  readonly type: ProposalTypeV2;
  readonly target: {
    readonly decision: TargetDecision;
    readonly entityId: string | null;
    readonly candidates: readonly { readonly entityId: string | null }[];
  };
  readonly fields: Readonly<Record<string, { readonly value: unknown } | undefined>>;
}

/** Each expected proposal's matched actual proposal index, or -1. */
export function matchTurn(
  expected: readonly ExpectedProposal[],
  actual: readonly Pick<ComparableProposal, "type">[],
): number[] {
  const taken = new Set<number>();
  return expected.map((proposal) => {
    const index = actual.findIndex(
      (candidate, at) => !taken.has(at) && candidate.type === proposal.type,
    );
    if (index >= 0) taken.add(index);
    return index;
  });
}

/** Whether a final target is the expected one: the record, for a link; offered, for an ask. */
export function targetMatches(
  expected: ExpectedProposal,
  actual: Pick<ComparableProposal, "target">,
): boolean {
  const { id, decision } = expected.target;
  if (actual.target.decision !== decision) return false;
  if (decision === "linked") return actual.target.entityId === id;
  if (decision === "ask")
    return actual.target.candidates.some((candidate) => candidate.entityId === id);
  return true;
}

/** Each key field the script expects, and whether the proposal has it exactly. */
export function keyFieldResults(
  expected: ExpectedProposal,
  actual: Pick<ComparableProposal, "fields"> | undefined,
) {
  const fields = expected.fields as Readonly<
    Record<string, { value: string | number } | undefined>
  >;
  return KEY_FIELDS[expected.type].flatMap((name) => {
    const want = fields[name];
    if (want === undefined) return [];
    return [{ name, ok: actual?.fields[name]?.value === want.value }];
  });
}
