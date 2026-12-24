// Whether a rep's words do nothing but set another company apart: "Quill Dental in Denver is a
// different company, so nothing changes there" (ADR-0076). There's nothing in that to record, and a
// note of it lands on the wrong customer. Pure. Every clause must be one of the few below, and one of
// them must name the company set apart: anything else may be news, so the answer is no.

const PRONOUN = "(?:they|it|that|this|those|these|that one|this one|those two|both)";
/** A name as written: capitals, perhaps with the place it's in. */
const NAME =
  "(?!(?:They|It|That|This|Those|These|Both|The|Their|Our|My|His|Her|We|I|He|She)\\b)[\\p{Lu}\\p{N}][\\p{L}\\p{N}'’-]*(?: (?:(?:in|of|the|at|out of|over in) )?(?:&|[\\p{Lu}\\p{N}][\\p{L}\\p{N}'’-]*))*";
const THING =
  "(?:deal|pilot|project|rollout|account|call|visit|renewal|expansion|conversation|meeting|record|one)s?";

const SEPARATE =
  "(?:is|are) (?:an? )?(?:completely |totally |whole )?(?:different|separate|other|unrelated) (?:compan(?:y|ies)|accounts?|customers?|clients?|business(?:es)?|firms?|shops?|ones?)(?: entirely| altogether| completely)?";
const APART = `(?:(?:is|are) )?not (?:part of|involved(?: in| with)?|related to|connected to)(?: (?:it|this|that|any of (?:it|this|that)|(?:this|that|the|our) ${THING}))?`;

const whole = (pattern: string) => new RegExp(`^(?:${pattern})$`, "u");
/** Sets a named company apart, by itself. */
const NAMED_SEPARATE = whole(
  `${NAME} ${SEPARATE}|(?:(?:that|it) is )?[Nn]ot to be confused with ${NAME}|[Nn]o relation to ${NAME}`,
);
/** Sets one apart only beside "nothing for them": alone, "Quill isn't part of the pilot" is news. */
const NAMED_APART = whole(`${NAME} ${APART}`);
const NOTHING =
  /^(?:there is )?(?:nothing|no (?:changes?|updates?|notes?))(?: (?:changes|to (?:log|update|change|record|add|note)))?(?: (?:for|on|to|with|about))?(?: (?:there|here|them|it|that|those|that one|either))?$/iu;
/** The same, of a name. Its case counts: ignoring it, any word would do, and matching could hang. */
const NOTHING_FOR_NAME = whole(
  `(?:[Tt]here is )?(?:[Nn]othing|[Nn]o (?:changes?|updates?|notes?)) (?:for|on|to|with|about) ${NAME}`,
);
const saysNothing = (clause: string) => NOTHING.test(clause) || NOTHING_FOR_NAME.test(clause);
/** "Not Quill Dental", which sets it apart once "They're a separate account" follows. */
const NOT_THEM = whole(`[Nn]ot ${NAME}`);
const THEY_SEPARATE = new RegExp(`^${PRONOUN} ${SEPARATE}$`, "iu");
/** Says nothing more, beside a clause that sets a company apart. */
const BESIDE = [
  whole(`(?:[Nn]ot )?${NAME}`),
  new RegExp(`^(?:${PRONOUN} )?(?:${SEPARATE}|${APART})$`, "iu"),
  new RegExp(
    `^(?:please )?(?:do not|i am not|we are not) (?:touch|updat|chang|logg?|record|discuss)(?:e|ing)?(?: anything)?(?: (?:for|on|to))?(?: (?:that|those|them|it|there|their))?(?: (?:${THING}|two))?(?: today)?$`,
    "iu",
  ),
  new RegExp(
    `^(?:leave|ignore|skip) (?:that|those|them|it)(?: (?:${THING}|two))?(?: (?:alone|out|as is))?$`,
    "iu",
  ),
];

/** The clauses, in full words: "They're" is "They are", and an "um" or a word said twice is gone. */
const clausesOf = (text: string): string[] =>
  text
    // One space at a time from here on, so no pattern below has a run of them to go over again.
    .replace(/\s+/g, " ")
    .replace(/’/g, "'")
    .replace(/,? ?\b(?:uh|um|er|you know)\b,?/giu, "")
    .replace(/\b(\p{L}+) \1\b/giu, "$1")
    .replace(/n't\b/gu, " not")
    .replace(/'re\b/gu, " are")
    .replace(/'m\b/gu, " am")
    .replace(/\b(it|that|there|this|one)'s\b/giu, "$1 is")
    .replace(/[()"“”]/gu, " ")
    .split(/[.,!;:—–]|\b(?:and|so|but|which|because|since)\b/iu)
    .map((clause) =>
      clause
        .replace(/\s+/g, " ")
        .trim()
        .replace(
          /^(?:okay|ok|well|oh|also|just|again|note that|to be clear|just to be clear) /iu,
          "",
        ),
    )
    .filter((clause) => clause !== "");

/** Whether the words do nothing but say that a company isn't the one meant. */
export function onlySetsApart(text: string): boolean {
  if (text.includes("?")) return false;
  const clauses = clausesOf(text);
  const some = (pattern: RegExp) => clauses.some((clause) => pattern.test(clause));
  const names =
    some(NAMED_SEPARATE) ||
    (some(NAMED_APART) && clauses.some(saysNothing)) ||
    (some(NOT_THEM) && some(THEY_SEPARATE));
  return (
    names &&
    clauses.every(
      (clause) =>
        NAMED_SEPARATE.test(clause) ||
        NAMED_APART.test(clause) ||
        saysNothing(clause) ||
        BESIDE.some((pattern) => pattern.test(clause)),
    )
  );
}
