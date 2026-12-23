// Other prompt rules for the quick check (./quick.ts), to compare before one goes into the product.
// A set is `rules/<name>.md`; its text replaces `RULES` (packages/agent/src/prompt.ts) in the request.
import { buildPrompt, SUBMIT_PROPOSALS } from "@earshot/agent";

/** The product's own rules: its prompt, up to what changes from call to call. */
export const PRODUCT_RULES = buildPrompt({
  utterances: [],
  callTime: "2026-01-01T00:00:00Z",
  timeZone: "UTC",
}).instructions.split("\n\nCall time: ")[0] as string;

const askAt = PRODUCT_RULES.indexOf(`Call ${SUBMIT_PROPOSALS} once`);
const askEnd = PRODUCT_RULES.indexOf("\n", askAt);
/** Around the sentence that asks for the tool call. For Groq the product swaps in another. */
const BEFORE_ASK = PRODUCT_RULES.slice(0, askAt);
export const ASK_SENTENCE = PRODUCT_RULES.slice(askAt, askEnd);
const AFTER_ASK = PRODUCT_RULES.slice(askEnd);

/** A set's name is a file's name, and nothing else can be: no folders, no dots. */
export function parseRulesName(text: string | undefined): string | null {
  const name = text?.trim() ?? "";
  if (name === "") return null;
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) {
    throw new Error(
      `--rules is the name of a file in packages/evals/rules, without ".md": lowercase letters, digits and single dashes, not ${JSON.stringify(name)}`,
    );
  }
  return name;
}

/** The file's text as rules; throws when it can't stand in for the product's. */
export function parseRules(text: string, name: string): string {
  const rules = text.replaceAll("\r\n", "\n").trim();
  if (rules.split(ASK_SENTENCE).length !== 2) {
    throw new Error(
      `rules/${name}.md must hold this sentence once, word for word, since the product rewords it for Groq: "${ASK_SENTENCE}"`,
    );
  }
  return rules;
}

/** A system prompt with its rules replaced, and the rest as the product wrote it. */
export function replaceRules(system: string, rules: string): string {
  const start = system.indexOf(BEFORE_ASK);
  const end = system.indexOf(AFTER_ASK, start);
  if (start < 0 || end < 0) throw new Error("the request doesn't hold the product's rules");
  const ask = system.slice(start + BEFORE_ASK.length, end);
  return (
    system.slice(0, start) +
    rules.replace(ASK_SENTENCE, () => ask) +
    system.slice(end + AFTER_ASK.length)
  );
}

/** A request's body, Groq's or Anthropic's, with its rules replaced. */
export function withRules(body: Record<string, unknown>, rules: string): Record<string, unknown> {
  type Message = { role: string; content: unknown };
  type Block = { type: string; text: string };
  if (Array.isArray(body.messages) && body.system === undefined) {
    const messages = (body.messages as Message[]).map((message) =>
      message.role === "system"
        ? { ...message, content: replaceRules(String(message.content), rules) }
        : message,
    );
    if (!messages.some(({ role }) => role === "system")) throw new Error("no system prompt");
    return { ...body, messages };
  }
  const system = Array.isArray(body.system)
    ? (body.system as Block[]).map((block) => ({ ...block, text: replaceRules(block.text, rules) }))
    : replaceRules(String(body.system), rules);
  return { ...body, system };
}
