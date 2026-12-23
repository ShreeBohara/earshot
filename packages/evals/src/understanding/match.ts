// How a proposal is compared with the one a script expects, for the understanding report and the live
// runs' scores. Apart from metrics.ts, whose imports reach the whole offline pipeline.
import type { ProposalTypeV2, TargetDecision } from "@earshot/core";
import { normalizeName } from "@earshot/understanding/names";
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

/** How well a card's key fields fit an expected one's: one up for each right, one down for each not. */
function fit(expected: ExpectedProposal, actual: Pick<ComparableProposal, "fields">): number {
  const extra = KEY_FIELDS[expected.type].filter(
    (name) => !(name in expected.fields) && actual.fields[name] !== undefined,
  );
  return keyFieldResults(expected, actual).reduce(
    (sum, field) => sum + (field.ok ? 1 : -1),
    -extra.length,
  );
}

/**
 * Each expected proposal's matched actual proposal index, or -1: within a type, as many pairs as
 * there can be, chosen so their key fields fit best together, and in order where they fit equally.
 * The record plays no part, so that a card linked to the wrong one is never paired away from sight.
 */
export function matchTurn(
  expected: readonly ExpectedProposal[],
  actual: readonly Pick<ComparableProposal, "type" | "fields">[],
): number[] {
  const matches = expected.map(() => -1);
  for (const type of new Set(expected.map((proposal) => proposal.type))) {
    const wanted = expected.flatMap((proposal, index) => (proposal.type === type ? [index] : []));
    const cards = actual.flatMap((candidate, at) => (candidate.type === type ? [at] : []));
    const fits = wanted.map((index) =>
      cards.map((at) =>
        fit(expected[index] as ExpectedProposal, actual[at] as (typeof actual)[number]),
      ),
    );
    best(fits).forEach((card, row) => {
      matches[wanted[row] as number] = cards[card] ?? -1;
    });
  }
  return matches;
}

/** The column for each row, or -1, that pairs the most rows and then adds up to the most. */
function best(fits: readonly (readonly number[])[]): number[] {
  // More than any sum of fits, so a pair always beats leaving a row out.
  const pair = 1_000;
  const seen = new Map<string, { sum: number; columns: number[] }>();
  const from = (row: number, taken: readonly number[]): { sum: number; columns: number[] } => {
    const line = fits[row];
    if (!line) return { sum: 0, columns: [] };
    const key = `${row}:${[...taken].sort((a, b) => a - b)}`;
    const known = seen.get(key);
    if (known) return known;
    let found = { sum: Number.NEGATIVE_INFINITY, columns: [] as number[] };
    // Only a strictly better sum replaces an earlier column, so ties stay in order.
    for (const column of [...line.keys(), -1]) {
      if (taken.includes(column)) continue;
      const rest = from(row + 1, column < 0 ? taken : [...taken, column]);
      const sum = rest.sum + (column < 0 ? 0 : pair + (line[column] ?? 0));
      if (sum > found.sum) found = { sum, columns: [column, ...rest.columns] };
    }
    seen.set(key, found);
    return found;
  };
  return from(0, []).columns;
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

/**
 * Whether a key field came out as expected: exactly, but for a stage and a contact's job title (the
 * only `title` in `KEY_FIELDS`). A stage is the rep's words, and the CRM's mapping finds the stage they
 * name whatever their capitals (`mapStage`, packages/crm). A title is free text to a CRM, which takes
 * "Head of operations" as well as "head of operations", so only its capitals are ignored.
 */
export function sameKeyField(name: string, want: unknown, got: unknown): boolean {
  if (got === want) return true;
  if (typeof want !== "string" || typeof got !== "string") return false;
  if (name === "stage") return normalizeName(got) === normalizeName(want);
  return name === "title" && got.toLowerCase() === want.toLowerCase();
}

/** Each key field the script expects, and whether the proposal has it (`sameKeyField`). */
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
    return [{ name, ok: sameKeyField(name, want.value, actual?.fields[name]?.value) }];
  });
}
