import type { TimelineSource } from "./index";
import { sameTimelineInstant } from "./instant";

interface StageEntry {
  stage: string;
  row: TimelineSource;
  prior?: string;
  returning: boolean;
}

const empty = () => ({ answer: null, citations: [] as string[] });
const subject = "(?:the|this|our|their) (?:account|opportunity|deal)";
const actor = "(?:(?:I|[Ww]e) )?";
const stage = "([A-Z][A-Za-z0-9-]*(?: [A-Z][A-Za-z0-9-]*){0,4})";
const end =
  "(?=$|[,:]| (?:stage\\b|after\\b|because\\b|for now\\b|today\\b|this morning\\b|in (?:our|the) pipeline\\b))";
const state = new RegExp(`^${actor}(?:put|left|kept) ${subject} in ${stage}${end}`);
const stated = new RegExp(
  `^(?:[Tt]he|[Oo]ur|[Tt]his|[Tt]heir) (?:deal|opportunity|account) (?:was|is|remains|remained|stays|stayed) in ${stage}${end}`,
);
const move = new RegExp(
  `^${actor}(?:moved|shifted|put|took) (${subject}|them|it) (back )?(?:(?:out of|from) ${stage} (?:and )?)?(?:back )?(?:in|into|to) ${stage}${end}`,
);
const standard = new Set([
  "Discovery",
  "Qualification",
  "Evaluation",
  "Proposal",
  "Negotiation",
  "Procurement",
  "Technical Validation",
  "Closed Won",
  "Closed Lost",
]);
const unsafe =
  /\b(?:if|might|perhaps|maybe|could|should|would|not|never|didn't|didn’t|mistake|mistaken|wrong|retract\w*|scratch that|ignore that|instead|other (?:deal|account|opportunity))\b/i;
const place =
  /\b(?:room|yard|floor|building|warehouse|office|hall|depot|site|campus|lab|suite|bay|lobby|park|street)\b/i;

const queryWords = new Set(
  "which what where was were is are did do had has have in the a an we i it they them this that our their deal opportunity account pipeline sales stage applied before after just immediately right directly previously prior to then returning return returned reverting reverted went go going moved move moving get back into from at originally its sat sitting sit found itself again when".split(
    " ",
  ),
);

function entries(rows: readonly TimelineSource[]): StageEntry[] {
  const result: StageEntry[] = [];
  const known = new Set(standard);
  for (const row of rows) {
    for (const sentence of row.text.replace(/\s+/g, " ").split(/[.!?;:]/)) {
      if (unsafe.test(sentence) || /\bno longer in\b/i.test(sentence)) {
        const retracts = /\b(?:retract\w*|scratch that|mistake|mistaken|wrong|ignore that)\b/i.test(
          sentence,
        );
        const deniesStage = /\b(?:not|never|no longer) in\b/i.test(sentence);
        if (retracts || deniesStage) result.length = 0;
        continue;
      }
      const clauses = sentence.split(/,? (?:and|so|but|then) (?=(?:I|[Ww]e) )/);
      for (const part of clauses) {
        const clause = part.trim().replace(/^(?:then|and|so) /i, "");
        const held = state.exec(clause) ?? stated.exec(clause);
        const moved = move.exec(clause);
        const label = held?.[1] ?? moved?.[4];
        if (!label || place.test(label)) continue;
        const pronoun = /^(?:them|it)$/.test(moved?.[1] ?? "");
        const returning = Boolean(moved && /\bback\b/.test(moved[0]));
        if (pronoun && !(returning && known.has(label) && result.length)) continue;
        // A coordinated pronoun needs a sales antecedent or a booking by the participants.
        if (pronoun && clauses.length > 1) {
          const lead = clauses[0]?.trim() ?? "";
          if (
            !/^(?:(?:the|our|their) (?:buyers?|customers?|clients?|account|opportunity|deal)\b|(?:I|we|they) (?:booked|scheduled|rescheduled|confirmed)\b)/i.test(
              lead,
            )
          )
            continue;
        }
        if (pronoun && /\b(?:interns?|equipment|tickets|files|chairs|samples)\b/i.test(sentence))
          continue;
        if (
          /\b(?:another|second|other|separate|also their) (?:deal|opportunity|account)\b/i.test(
            row.text,
          )
        )
          continue;
        result.push({ stage: label, row, prior: moved?.[3], returning });
        known.add(label);
      }
    }
  }
  return result;
}

/** The caller scopes and orders rows by account and cutoff before building the ledger. */
export function answerStageLedger(rows: readonly TimelineSource[], prompt: string) {
  const question = prompt.toLowerCase().split("?")[0] ?? "";
  if (
    !/\b(?:stage|pipeline)\b/.test(question) ||
    !/\b(?:back|return\w*|revert\w*)\b/.test(question)
  )
    return;
  if (/\b(?:date|when|how|why|who|would|could|might|if|and (?:what|which|the))\b/.test(question))
    return empty();
  if (
    !/\b(?:which|what) (?:[a-z-]+ ){0,3}stage\b|\bwhere (?:in|was|did)\b|\b(?:give|name|identify) (?:the )?(?:previous |prior )?stage\b/.test(
      question,
    )
  )
    return empty();
  const before = /\b(?:before|prior to|previous)\b/.test(question);
  const history = entries(rows);
  const candidates = history.filter((entry) => entry.returning);
  const destination = /\b(?:back|return(?:ed|ing)?|revert(?:ed|ing)?) (?:to|into) ([a-z][a-z -]*)$/
    .exec(question)?.[1]
    ?.trim();
  if (destination && !candidates.some((entry) => entry.stage.toLowerCase() === destination))
    return empty();
  // A date, named actor, or other deal adds a constraint the ledger cannot verify.
  let scope = question;
  for (const entry of [...history].sort((a, b) => b.stage.length - a.stage.length)) {
    scope = scope.replaceAll(entry.stage.toLowerCase(), " stage ");
  }
  if ((scope.match(/[a-z0-9-]+/g) ?? []).some((word) => !queryWords.has(word))) return empty();
  const named = history.filter((entry) => question.includes(entry.stage.toLowerCase()));
  const matches = named.length
    ? candidates.filter((entry) => named.some((name) => name.stage === entry.stage))
    : candidates;
  if (matches.length !== 1) return empty();
  const transition = matches[0];
  if (!transition) return empty();
  const prior = history[history.indexOf(transition) - 1];
  if (!transition.prior && (!prior || prior.stage === transition.stage)) return empty();
  if (
    prior &&
    prior.row.id !== transition.row.id &&
    sameTimelineInstant(prior.row.recordedAt, transition.row.recordedAt)
  )
    return empty();
  const previousStage = transition.prior ?? prior?.stage;
  if (!previousStage) return empty();
  return {
    answer: before ? previousStage : transition.stage,
    citations: [
      ...new Set([...(transition.prior || !prior ? [] : [prior.row.id]), transition.row.id]),
    ],
  };
}
