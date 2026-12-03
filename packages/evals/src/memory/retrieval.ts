import { type TimelineSource, timelineAt } from "@earshot/understanding/timeline";
import type { readFixture } from "./index";

type Fixture = ReturnType<typeof readFixture>;

function tokens(text: string): string[] {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

// BM25 with fixed k1=1.2 and b=0.75. Each distinct query token contributes
// once. Document lengths and term frequencies use only account- and time-eligible turns.
function lexicalRank(eligible: readonly TimelineSource[], prompt: string): string[] {
  const query = [...new Set(tokens(prompt))];
  const documents = eligible.map(({ id, text }) => {
    const words = tokens(text);
    const frequencies = new Map<string, number>();
    for (const word of words) frequencies.set(word, (frequencies.get(word) ?? 0) + 1);
    return { id, length: words.length, frequencies };
  });
  const averageLength =
    documents.reduce((sum, document) => sum + document.length, 0) / documents.length;
  if (!averageLength) return [];

  const weights = query.map((term) => {
    const frequency = documents.filter((document) => document.frequencies.has(term)).length;
    return { term, idf: Math.log1p((documents.length - frequency + 0.5) / (frequency + 0.5)) };
  });
  const k1 = 1.2;
  const b = 0.75;
  return documents
    .map(({ id, length, frequencies }) => {
      const normalization = k1 * (1 - b + (b * length) / averageLength);
      const score = weights.reduce((sum, { term, idf }) => {
        const count = frequencies.get(term) ?? 0;
        return sum + (idf * count * (k1 + 1)) / (count + normalization);
      }, 0);
      return { id, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(({ id }) => id);
}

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
