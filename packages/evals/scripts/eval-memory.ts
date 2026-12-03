// Candidate JSON: [{ "questionId": "q1", "answer": "short answer", "citations": ["source-id"] }].
// For an unknown answer, use null with an empty citations array. Omitted questions score zero.
import { readFileSync } from "node:fs";
import { readFixture, scoreAnswers } from "../src/memory";
import { run, userPath } from "./args";

run(() => {
  const args = process.argv.slice(2);
  const paths = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i];
    const value = args[i + 1];
    if (
      (name !== "--fixture" && name !== "--answers") ||
      paths.has(name) ||
      !value ||
      value.startsWith("--")
    ) {
      throw new Error("Usage: eval:memory [--fixture path] [--answers path]");
    }
    paths.set(name, userPath(value));
  }
  const path = paths.get("--fixture") ?? new URL("../memory/timeline.v1.json", import.meta.url);
  const fixture = readFixture(JSON.parse(readFileSync(path, "utf8")));
  console.log(`Fixture: ${fixture.questions.size} questions, ${fixture.sources.size} sources.`);
  const candidate = paths.get("--answers");
  if (!candidate) {
    console.log("Fixture validated. Supply --answers path to score independent answers.");
    return;
  }
  const report = scoreAnswers(fixture, JSON.parse(readFileSync(candidate, "utf8")));
  for (const failure of report.failures)
    console.log(`${failure.questionId}: ${failure.reasons.join(", ")}`);
  const overallPassed = report.correct * 100 >= report.total * 95;
  console.log(
    `Submitted ${report.submitted}/${report.total}. Correct with required evidence or abstention: ${report.correct}/${report.total}. Overall 95% target: ${overallPassed ? "met" : "missed"}.`,
  );
  if (report.known === 0)
    throw new Error("No answerable questions to score against the 95% target.");
  const passed = report.supportedKnown * 100 >= report.known * 95;
  console.log(
    `Supported answers on answerable questions: ${report.supportedKnown}/${report.known} (${((100 * report.supportedKnown) / report.known).toFixed(1)}%). Answerable 95% target: ${passed ? "met" : "missed"}.`,
  );
  if (!passed || !overallPassed) process.exitCode = 1;
});
