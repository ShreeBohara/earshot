import { lexicalRank, type TimelineSource, timelineAt } from "@earshot/understanding/timeline";
import type { readFixture } from "./index";

type Fixture = ReturnType<typeof readFixture>;

// BM25 lives in @earshot/understanding/timeline (`lexicalRank`), shared with the model reader's
// context selection (Phase 7 WP1), so these numbers measure the ranking the reader uses.
export function retrieve(
  sources: readonly TimelineSource[],
  accountId: string,
  asOf: string,
  prompt: string,
) {
  const eligible = timelineAt(sources, accountId, asOf);
  return {
    lexical: lexicalRank(eligible, prompt),
    newest: eligible
      .slice(-3)
      .reverse()
      .map(({ id }) => id),
  };
}

function covers(retrieved: string[], alternatives: string[][]): boolean {
  return alternatives.some((evidence) => evidence.every((id) => retrieved.includes(id)));
}

export function scoreRetrieval(fixture: Fixture) {
  const sources = [...fixture.sources.values()];
  const report = { answerable: 0, lexicalTop1: 0, lexicalTop3: 0, newestTop3: 0 };
  for (const { accountId, asOf, prompt, expected } of fixture.questions.values()) {
    if (expected.answer === null) continue;
    report.answerable++;
    const { lexical, newest } = retrieve(sources, accountId, asOf, prompt);
    if (covers(lexical.slice(0, 1), expected.support)) report.lexicalTop1++;
    if (covers(lexical.slice(0, 3), expected.support)) report.lexicalTop3++;
    if (covers(newest, expected.support)) report.newestTop3++;
  }
  return report;
}
