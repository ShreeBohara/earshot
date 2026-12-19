// A memory fixture's questions as the model reader takes them (Phase 7 WP1; ADR 0057): the inputs
// `answerQuestion` gets, and the prompt it sends (`prepareQuestion`, the reader's own), for the
// cassette generator, the offline replay, and the live runner alike.
import { type PreparedQuestion, prepareQuestion } from "@earshot/agent/memory";
import type { TimelineSource } from "@earshot/understanding/timeline";
import type { readFixture } from "../index";

/** A fixture, read and validated by the scorer's `readFixture`. */
export type MemoryFixture = ReturnType<typeof readFixture>;
/** One of its questions. */
export type FixtureQuestion = MemoryFixture["questions"] extends Map<string, infer Q> ? Q : never;

/** A question as `answerQuestion` takes it, without the provider, key, fetch, and signal. */
export interface QuestionInput {
  readonly sources: readonly TimelineSource[];
  readonly accountId: string;
  readonly asOf: string;
  readonly question: string;
}

/** Every source of the fixture: the reader keeps each question's account's, by its instant. */
export function fixtureSources(fixture: MemoryFixture): TimelineSource[] {
  return [...fixture.sources.values()];
}

export function questionInput(
  sources: readonly TimelineSource[],
  question: FixtureQuestion,
): QuestionInput {
  return {
    sources,
    accountId: question.accountId,
    asOf: question.asOf,
    question: question.prompt,
  };
}

/** The context and prompt the reader sends for a question. */
export function preparedQuestion(
  sources: readonly TimelineSource[],
  question: FixtureQuestion,
): PreparedQuestion {
  return prepareQuestion(questionInput(sources, question));
}
