// The memory reader's one tool, `submit_answer` (Phase 7 WP1; ADR 0057), forced on both providers
// through the same adapters as extraction and the recap:
//
//   { answer: string | null, citations: [{ turn: "T3", quote: "the turn's own words" }] }
//
// The wire schema carries types and nullability only, so Anthropic's strict tool use takes it and
// Groq's strict rules would too (every property required, no extra ones). The limits it can't carry
// (lengths and counts) are checked by `submitAnswerInput`'s refinement on every attempt, and drive
// the one retry. Whether a label was in the prompt, and a quote in its turn, are the checks' job
// (`./checks.ts`), never validation's: a bad citation is dropped, not retried.
import { z } from "zod";
import { toToolSchema } from "../schema";

/** The tool's name, as the prompt and the forced tool choice spell it. */
export const SUBMIT_ANSWER = "submit_answer";

/** The longest answer: a short answer is a name, a date, an amount, or a few words. */
export const MAX_MEMORY_ANSWER_CHARS = 300;
/** The most citations in one answer. */
export const MAX_MEMORY_CITATIONS = 8;
/** The longest quote: a sentence or two of a turn. */
export const MAX_MEMORY_QUOTE_CHARS = 400;
/** The longest turn label (`T1` to `T9999…`). */
export const MAX_MEMORY_LABEL_CHARS = 12;

const Citation = z.strictObject({
  turn: z.string().describe("The turn's label, exactly as shown: T1, T2, and so on."),
  quote: z
    .string()
    .describe(
      `The exact words from that turn that support the answer, copied character for character, at most ${MAX_MEMORY_QUOTE_CHARS} characters.`,
    ),
});

const SubmitAnswerWire = z.strictObject({
  answer: z
    .string()
    .nullable()
    .describe(
      "The short answer, in exactly the format the question asks for; or null when the turns don't establish it.",
    ),
  citations: z
    .array(Citation)
    .describe(
      `Every turn the answer needs and only those, at most ${MAX_MEMORY_CITATIONS}. Empty when the answer is null.`,
    ),
});
export type SubmitAnswerInput = z.infer<typeof SubmitAnswerWire>;
/** One citation as the model writes it: a turn's label and the words it quotes. */
export type MemoryToolCitation = SubmitAnswerInput["citations"][number];

/**
 * The tool's input with every check its JSON Schema can't carry. Issues name the path and the
 * problem, never the value, because they go back to the model in the retry.
 */
export const submitAnswerInput = SubmitAnswerWire.superRefine((input, ctx) => {
  const issue = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: "custom", path, message });
  if (input.answer !== null) {
    if (input.answer.trim() === "") issue(["answer"], "answer is empty; use null to abstain");
    if (input.answer.length > MAX_MEMORY_ANSWER_CHARS) {
      issue(["answer"], `answer is longer than ${MAX_MEMORY_ANSWER_CHARS} characters`);
    }
  }
  if (input.citations.length > MAX_MEMORY_CITATIONS) {
    issue(["citations"], `at most ${MAX_MEMORY_CITATIONS} citations`);
  }
  input.citations.forEach((citation, index) => {
    const at = ["citations", index];
    if (citation.turn.trim() === "") issue([...at, "turn"], "turn is empty");
    if (citation.turn.length > MAX_MEMORY_LABEL_CHARS) {
      issue([...at, "turn"], "turn is not a label like T1");
    }
    if (citation.quote.trim() === "") issue([...at, "quote"], "quote is empty");
    if (citation.quote.length > MAX_MEMORY_QUOTE_CHARS) {
      issue([...at, "quote"], `quote is longer than ${MAX_MEMORY_QUOTE_CHARS} characters`);
    }
  });
});

/** The JSON Schema both adapters send as the tool's input schema. */
export const SUBMIT_ANSWER_JSON_SCHEMA = toToolSchema(
  z.toJSONSchema(SubmitAnswerWire, { target: "draft-7", io: "input", unrepresentable: "throw" }),
) as { [key: string]: unknown };

export const SUBMIT_ANSWER_DESCRIPTION =
  "Submit the answer to the rep's question, or null to abstain, with a citation for every turn the answer needs, each quoting that turn's exact words. Call it exactly once.";
