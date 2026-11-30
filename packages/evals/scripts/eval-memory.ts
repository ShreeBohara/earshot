// Candidate JSON: [{ "questionId": "q1", "answer": "short answer", "citations": ["source-id"] }].
// For an unknown answer, use null with an empty citations array. Omitted questions score zero.
import { readFileSync } from "node:fs";
import { readFixture, scoreAnswers } from "../src/memory";
import { run, userPath } from "./args";

run(() => {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== "--answers" || !args[1])) {
    throw new Error("Usage: eval:memory [--answers path]");
  }
  const path = new URL("../memory/timeline.v1.json", import.meta.url);
  const fixture = readFixture(JSON.parse(readFileSync(path, "utf8")));
  console.log(
    `Seed fixture: ${fixture.questions.size} questions, ${fixture.sources.size} sources.`,
  );
  const candidate = args[1];
  if (!candidate) {
    console.log("Fixture validated. Supply --answers path to score independent answers.");
    return;
  }
  const report = scoreAnswers(fixture, JSON.parse(readFileSync(userPath(candidate), "utf8")));
  for (const failure of report.failures)
    console.log(`${failure.questionId}: ${failure.reasons.join(", ")}`);
  const overallPassed = report.correct * 100 >= report.total * 95;
  console.log(
    `Submitted ${report.submitted}/${report.total}. Correct with required evidence or abstention: ${report.correct}/${report.total}. Overall seed 95% target: ${overallPassed ? "met" : "missed"}.`,
  );
  if (report.known === 0)
    throw new Error("No answerable questions to score against the 95% target.");
  const passed = report.supportedKnown * 100 >= report.known * 95;
  console.log(
    `Supported answers on answerable seed questions: ${report.supportedKnown}/${report.known} (${((100 * report.supportedKnown) / report.known).toFixed(1)}%). Answerable seed 95% target: ${passed ? "met" : "missed"}. The full roadmap gate needs about 200 questions.`,
  );
  if (!passed || !overallPassed) process.exitCode = 1;
});
