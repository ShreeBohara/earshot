// The deal stages Earshot expects to hear: HubSpot's defaults, which the demo CRM uses too, by the
// labels the inbox shows. A short fixed list, unlike the CRM's records, so the speech engine gets
// it as keyterms and the model gets it in the tool's schema (ADR-0060). A test in the web app holds
// it to the demo CRM's stages. A CRM with stages of its own still works as before: the model
// writes the rep's words, and the sync reads them against that CRM's stages (ADR-0041).
import { foldName, similarity, wordSimilarity } from "./names";
import { negationScopes } from "./normalize/negation";
import { matchPhrase, overlaps, type TextToken, tokenize } from "./normalize/text";

export const DEAL_STAGE_LABELS = [
  "Appointment scheduled",
  "Qualified to buy",
  "Presentation scheduled",
  "Decision maker bought in",
  "Contract sent",
  "Closed won",
  "Closed lost",
] as const;

/**
 * What a card asks when the model named a stage its quote doesn't say ("Closed Won" from "market
 * closed to win"): the model's stage, then the other listed stage most like the quote and that
 * stage together, so "Closed won" is asked beside "Closed lost". Null for a stage that isn't
 * listed, where there's nothing to offer beside it.
 */
export function stageReadings(value: string, quote: string): [string, string] | null {
  const written = foldName(value);
  const said = foldName(quote);
  if (!DEAL_STAGE_LABELS.some((label) => foldName(label) === written)) return null;
  const [next] = DEAL_STAGE_LABELS.filter((label) => foldName(label) !== written)
    .map((label) => {
      const name = foldName(label);
      return { label, score: likeness(name, said) + likeness(name, written) };
    })
    .sort((a, b) => b.score - a.score);
  return next ? [value, next.label] : null;
}

const likeness = (a: string, b: string) => Math.max(similarity(a, b), wordSimilarity(a, b));

/** Plain words for a stage, beside its own: enough for a question, never for the stage itself. */
const PLAIN_WORDS: Readonly<Record<(typeof DEAL_STAGE_LABELS)[number], string>> = {
  "Appointment scheduled": "meeting booked call",
  "Qualified to buy": "qualify qualifies budget",
  "Presentation scheduled": "present presenting demo booked",
  "Decision maker bought in": "decided approved approves approval backs signed board buy",
  "Contract sent": "contracts agreement paperwork docusign send sending",
  "Closed won":
    "close closing win wins winning won bought buy buying purchase purchased po done land landed sign signs signed signing signature countersigned inked",
  "Closed lost":
    "close closing lose loses losing loss lost dead else elsewhere another competitor competitors rival pulled plug backed walked died declined cancelled canceled passed passing out off no not never cannot isnt arent wont dont didnt",
};
/** Words of the stages' names that say nothing of the stage: "agreed to". */
const SAYS_NOTHING: ReadonlySet<string> = new Set(["to", "in"]);
/** How alike two words are when one may be the other, misheard: "contact" and "contract". */
const HEARD_AS = 0.75;

/**
 * Whether a quote that doesn't say a listed stage still has a word that may mean it: one of the
 * stage's own, perhaps misheard, or a plain word for it ("they signed"). "It's a go" has none for
 * "Closed won". True for a stage that isn't listed: there's nothing to hold it to.
 */
export function hintsAtStage(value: string, quote: string): boolean {
  const label = DEAL_STAGE_LABELS.find((stage) => foldName(stage) === foldName(value));
  if (label === undefined) return true;
  const words = foldName(quote).split(" ");
  const plain = new Set(PLAIN_WORDS[label].split(" "));
  const own = foldName(label)
    .split(" ")
    .filter((word) => !SAYS_NOTHING.has(word));
  return words.some(
    (word) => plain.has(word) || own.some((name) => similarity(name, word) >= HEARD_AS),
  );
}

// ─── Stages the rep said ─────────────────────────────────────────────────────────────────────

/** A listed stage the rep said, as somewhere a deal may have moved to. */
export interface SpokenStage {
  /** The stage's label. */
  readonly stage: string;
  /** The sentence that says it, as transcribed. */
  readonly sentence: string;
  /**
   * That sentence, with the one before it when it opens with "so": "Countersigned this morning.
   * So mark it closed won." gives the move and its reason. A note that says no more repeats it.
   */
  readonly said: string;
}

/** Up to a period, a question or exclamation mark, a semicolon, or a line break; "1.5" is whole. */
const SENTENCE = /(?:[^.!?;\n]|[.!?;](?=[^\s.!?;]))+[.!?;]*/gu;

const STAGE_PATTERNS = DEAL_STAGE_LABELS.map((stage) => ({
  stage,
  pattern: new RegExp(
    `(?<![\\p{L}\\p{N}])${stage.split(" ").join("[\\s-]+")}(?![\\p{L}\\p{N}])`,
    "giu",
  ),
}));

/** Before a stage, up to a "so" or a "but", even across a comma: "Once legal signs, closed won". */
const CONDITIONS = [["once"], ["if"], ["unless"], ["until"], ["till"], ["as", "soon", "as"]];
/** Before a stage in the same clause: it hasn't happened yet, or the deal stays where it is. */
const NO_MOVE = [
  ["when"],
  ["whenever"],
  ["before"],
  ...["keep", "keeps", "keeping", "kept", "stay", "stays", "staying", "stayed"].map((w) => [w]),
  ...["leave", "remain", "remains", "still"].map((w) => [w]),
];
/** Just before a stage: where the deal was. */
const LEFT_BEHIND: ReadonlySet<string> = new Set(["from", "past"]);
/** Words that start a new thought: what came before them says nothing about what follows. */
const FRESH_START: ReadonlySet<string> = new Set(["so", "but"]);
/** "Don't forget to mark it closed won" asks for the move, though "don't" is a negation. */
const REMINDER = /^(?:forget|believe)\b/iu;
const NOT_YET = /^\W*not yet\b/iu;

/**
 * The listed stages a turn says a deal may have moved to, in order (ADR-0063). A stage counts only
 * word for word; one that is negated ("isn't closed won yet"), waits on something ("once it's
 * closed won"), or is where the deal stays or was ("keep it at contract sent") doesn't. Anything
 * less clear counts, since the answer is a question to the rep and never a change on its own.
 */
export function spokenStages(text: string): SpokenStage[] {
  const sentences = text.match(SENTENCE) ?? [];
  return sentences.flatMap((raw, at) => {
    const tokens = tokenize(raw);
    const negated = negationScopes(raw).filter(
      ({ scopeSpan }) => !REMINDER.test(raw.slice(scopeSpan[0])),
    );
    const found = STAGE_PATTERNS.flatMap(({ stage, pattern }) =>
      [...raw.matchAll(pattern)].map((match) => ({
        stage,
        span: [match.index, match.index + match[0].length] as const,
      })),
    );
    const sentence = raw.trim();
    const reason = tokens[0]?.key === "so" ? sentences[at - 1]?.trim() : undefined;
    const said = reason === undefined ? sentence : `${reason} ${sentence}`;
    return found
      .filter(
        ({ span }) =>
          !negated.some(({ scopeSpan }) => overlaps(scopeSpan, span)) &&
          !waitsOrStays(tokens, span) &&
          !NOT_YET.test(raw.slice(span[1]) + (sentences[at + 1] ?? "")),
      )
      .sort((a, b) => a.span[0] - b.span[0])
      .map(({ stage }) => ({ stage, sentence, said }));
  });
}

/** Whether the words around a stage make it a condition, or where the deal stays or was. */
function waitsOrStays(
  tokens: readonly TextToken[],
  [start, end]: readonly [number, number],
): boolean {
  const starts = (at: number, phrases: readonly (readonly string[])[]) =>
    phrases.some((phrase) => matchPhrase(tokens, at, phrase) >= 0);
  const first = tokens.findIndex((token) => token.end > start);
  const before = tokens[first - 1]?.key === "the" ? first - 2 : first - 1;
  if (LEFT_BEHIND.has(tokens[before]?.key ?? "")) return true;
  let sameClause = true;
  for (let at = first - 1; at >= 0; at -= 1) {
    const token = tokens[at];
    if (!token || FRESH_START.has(token.key)) break;
    if (token.kind === "punct") sameClause = false;
    if (starts(at, CONDITIONS) || (sameClause && starts(at, NO_MOVE))) return true;
  }
  const next = tokens.findIndex((token) => token.start >= end);
  if (next < 0) return false;
  if (tokens[next]?.key.endsWith("n't")) return true;
  for (let at = next; tokens[at]?.kind === "word"; at += 1) {
    if (starts(at, CONDITIONS)) return true;
  }
  return false;
}
