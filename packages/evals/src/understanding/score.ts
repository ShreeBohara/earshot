// How a finished debrief compares with its script, for runs on real providers: suggestions right,
// wrong, and missed, records linked wrongly, and words misheard. The matching and the checks are
// the understanding eval's (metrics.ts); the turns come from the session's own events (check.ts).
//
// - Right: the script expects it, and the record and every key field are right (`sameKeyField`).
// - Asked: right but for the record, which it asks about, offering the right one. The rep picks.
// - Wrong: it was suggested, and it's neither: a wrong record or field, or nothing expected it.
// - Missed: the script expects it, and nothing of its type was suggested.
//
// Asking is the linker working as built. The scripts assume their account is open in Earshot: without
// it, the 30 scripts' 100 suggestions come to 59 right and 41 asked, even with every word heard and a
// perfect model. A link to the right record is right even where the script expects a question. Free text (a note's body, a task's title) isn't
// compared: a model words it its own way.
import type { ActualProposal, ActualTurn } from "../check";
import { type DebriefTurn, type ExpectedProposal, KEY_FIELDS } from "../schema";
import { turnTranscript } from "../session";
import { wordErrors } from "../words";
import { keyFieldResults, matchTurn, targetMatches } from "./match";

export interface DebriefScore {
  readonly expected: number;
  readonly right: number;
  readonly asked: number;
  readonly wrong: number;
  readonly missed: number;
  /** Expected suggestions linked to a record the script doesn't mean, as the rep last saw them. */
  readonly wrongAccounts: number;
  /** The same before the second witness had its say; equal when it was off. */
  readonly wrongAccountsBeforeWitness: number;
  /** Expected suggestions whose record was decided (linked, or new) before the witness. */
  readonly accountsDecided: number;
  /** Words the script says, and how many were heard wrong. */
  readonly words: number;
  readonly wordErrors: number;
}

/** One expected suggestion, and what came of it. */
export interface ScoredProposal {
  readonly expected: ExpectedProposal;
  readonly result: "right" | "asked" | "wrong" | "missed";
  /** The record is the expected one, or a question that offers it. */
  readonly recordRight: boolean;
  /** Key fields the script expects that came back different. */
  readonly wrongFields: readonly string[];
}

export interface ScoreOptions {
  /** The session's record ids as dataset ids (`datasetIdsFor`). */
  readonly targetIds?: ReadonlyMap<string, string>;
}

/** `ActualProposal` as metrics.ts reads one, in dataset ids. */
function comparable(proposal: ActualProposal, options: ScoreOptions, witnessed: boolean) {
  const toDataset = (id: string | null) =>
    id === null ? null : (options.targetIds?.get(id) ?? id);
  const asked = witnessed ? proposal.askedByWitness : null;
  return {
    type: proposal.type,
    fields: proposal.fields,
    target: {
      decision: asked ? ("ask" as const) : proposal.decision,
      entityId: asked ? null : toDataset(proposal.targetEntityId),
      candidates: (asked ?? proposal.candidates).map((id) => ({ entityId: toDataset(id) })),
    },
  };
}

/** Scores each script turn against the turn at the same place in the session. */
export function scoreDebrief(
  script: readonly DebriefTurn[],
  turns: readonly ActualTurn[],
  options: ScoreOptions = {},
): { readonly score: DebriefScore; readonly proposals: readonly ScoredProposal[] } {
  const proposals: ScoredProposal[] = [];
  let suggested = 0;
  let wrongAccounts = 0;
  let wrongAccountsBeforeWitness = 0;
  let accountsDecided = 0;
  let words = 0;
  let misheard = 0;
  script.forEach((turn, index) => {
    const turnActual = turns[index];
    const actual = turnActual?.proposals ?? [];
    const before = actual.map((proposal) => comparable(proposal, options, false));
    const after = actual.map((proposal) => comparable(proposal, options, true));
    suggested += actual.length;
    const heard = wordErrors(turnTranscript(turn), turnActual?.transcript ?? "");
    words += heard.said;
    misheard += heard.errors;
    const matches = matchTurn(turn.expect, after);
    turn.expect.forEach((expected, n) => {
      const at = matches[n] ?? -1;
      const first = before[at];
      const last = after[at];
      if (!first || !last) {
        proposals.push({ expected, result: "missed", recordRight: false, wrongFields: [] });
        return;
      }
      const elsewhere = (target: typeof first.target) =>
        target.decision === "linked" && target.entityId !== expected.target.id;
      if (elsewhere(first.target)) wrongAccountsBeforeWitness++;
      if (elsewhere(last.target)) wrongAccounts++;
      if (first.target.decision === "linked" || first.target.decision === "new") accountsDecided++;
      // With the account open, Earshot can link what the script expects it to ask about.
      const linked =
        targetMatches(expected, last) ||
        (last.target.decision === "linked" && last.target.entityId === expected.target.id);
      const asked =
        !linked &&
        last.target.decision === "ask" &&
        last.target.candidates.some((candidate) => candidate.entityId === expected.target.id);
      const recordRight = linked || asked;
      const wrongFields = [
        ...keyFieldResults(expected, last).flatMap((field) => (field.ok ? [] : [field.name])),
        // A key field the script doesn't expect is wrong too: an invented amount, say.
        ...KEY_FIELDS[expected.type].filter(
          (name) => !(name in expected.fields) && last.fields[name] !== undefined,
        ),
      ];
      const ok = recordRight && wrongFields.length === 0;
      const result = ok ? (asked ? "asked" : "right") : "wrong";
      proposals.push({ expected, result, recordRight, wrongFields });
    });
  });
  const count = (result: ScoredProposal["result"]) =>
    proposals.filter((proposal) => proposal.result === result).length;
  const right = count("right");
  const asked = count("asked");
  return {
    proposals,
    score: {
      expected: proposals.length,
      right,
      asked,
      wrong: suggested - right - asked,
      missed: count("missed"),
      wrongAccounts,
      wrongAccountsBeforeWitness,
      accountsDecided,
      words,
      wordErrors: misheard,
    },
  };
}
