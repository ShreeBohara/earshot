// The quick check's sets of prompt rules on disk (src/quick-rules.ts says what one is).
import { readdirSync, readFileSync } from "node:fs";
import { parseRules, parseRulesName } from "../src/quick-rules";

const RULES_DIR = new URL("../rules/", import.meta.url);

export interface RulesSet {
  readonly name: string;
  readonly text: string;
}

/** The sets there are, by name. */
export function rulesNames(): string[] {
  return readdirSync(RULES_DIR)
    .filter((file) => file.endsWith(".md") && file !== "README.md")
    .map((file) => file.slice(0, -".md".length))
    .sort();
}

/** The named set, or null for the product's own rules. */
export function readRules(given: string | undefined): RulesSet | null {
  const name = parseRulesName(given);
  if (name === null) return null;
  const names = rulesNames();
  if (!names.includes(name)) {
    throw new Error(
      `There's no packages/evals/rules/${name}.md. There is: ${names.join(", ") || "none yet"}`,
    );
  }
  return { name, text: parseRules(readFileSync(new URL(`${name}.md`, RULES_DIR), "utf8"), name) };
}
