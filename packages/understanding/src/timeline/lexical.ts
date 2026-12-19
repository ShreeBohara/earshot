// Lexical ranking of an account's turns for a question (Phase 7 WP1; ADR 0057): BM25 with fixed
// k1 = 1.2 and b = 0.75. The memory eval's retrieval diagnostic measured it on independent.v1
// before the model reader existed, and the reader uses it to choose older turns once an account's
// history outgrows the context budget. Pure: no I/O, no clock.

/** Words for ranking: NFKC, lowercased, runs of letters and digits. */
export function lexicalTokens(text: string): string[] {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

/**
 * The IDs of `turns` that share a word with `query`, best first by BM25 (k1 = 1.2, b = 0.75),
 * ties by ID. Each distinct query word counts once. Document lengths and frequencies come from
 * `turns` alone, so the caller decides which turns are eligible (usually `timelineAt`'s).
 */
export function lexicalRank(
  turns: readonly { readonly id: string; readonly text: string }[],
  query: string,
): string[] {
  const words = [...new Set(lexicalTokens(query))];
  const documents = turns.map(({ id, text }) => {
    const tokens = lexicalTokens(text);
    const frequencies = new Map<string, number>();
    for (const token of tokens) frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
    return { id, length: tokens.length, frequencies };
  });
  const averageLength =
    documents.reduce((sum, document) => sum + document.length, 0) / documents.length;
  if (!averageLength) return [];

  const weights = words.map((term) => {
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
