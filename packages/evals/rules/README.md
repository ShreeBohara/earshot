# Prompt rules to compare

Each file here is one set of rules for the quick check in [docs/live-run.md](../../../docs/live-run.md). Its whole text stands in for `RULES` in [packages/agent/src/prompt.ts](../../agent/src/prompt.ts), so several can be compared on the same scripts before one goes into the product. Nothing in the product reads this folder.

- **Name:** lowercase letters, digits and dashes, such as `short-quotes.md`. Type `short-quotes` in the workflow's **rules** box. Empty means the product's own rules.
- **Text:** start from a copy of `RULES`. In place of `${ASK_FOR_PROPOSALS.tool}`, write out the sentences it stands for, just above it in that file, word for word. The product rewords them for Groq, which answers in JSON, and the check has to do the same. It refuses a file without them.
- **What a set can't change:** the call time and the open account, which follow the rules, and the descriptions in the answer's schema.
- **Don't quote a debrief's words** from `../debriefs` in a rule. The score would only show that the model had seen them. If a rule is written from a script's mistake, add that script to `TUNED_SCRIPTS` in `../src/live.ts`.
- A set must be on `main` before the workflow can use it.
