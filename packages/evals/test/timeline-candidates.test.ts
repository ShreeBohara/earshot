import { expect, test } from "vitest";
import { buildTimelineCandidates } from "../scripts/timeline-candidates";

const source = {
  id: "evidence-47",
  accountId: "account-51",
  sessionId: "session-1",
  utteranceId: "utterance-1",
  recordedAt: "2028-01-08T10:00:00Z",
  text: "Veloria confirmed March 4, 2028 as its pilot kickoff date.",
};
const question = {
  id: "unlabelled",
  accountId: source.accountId,
  asOf: "2028-01-09T10:00:00Z",
  prompt: "What date is Veloria targeting for the pilot kickoff? Give an ISO date (YYYY-MM-DD).",
};

test("question IDs and labels do not influence timeline answers", () => {
  const result = { answer: "2028-03-04", citations: [source.id] };

  expect(buildTimelineCandidates({ sources: [source], questions: [question] })).toEqual([
    { questionId: question.id, ...result },
  ]);
  expect(
    buildTimelineCandidates({
      version: 42,
      sources: [{ ...source, answer: "2029-01-01", citations: ["forged-evidence"] }],
      questions: [
        {
          ...question,
          id: "renamed",
          expected: { answer: "2029-01-01", support: [["forged-evidence"]] },
        },
      ],
    }),
  ).toEqual([{ questionId: "renamed", ...result }]);
});

test("rejects timestamps without seconds instead of dropping data", () => {
  const incomplete = "2028-01-08T10:00Z";
  expect(() =>
    buildTimelineCandidates({
      sources: [{ ...source, recordedAt: incomplete }],
      questions: [question],
    }),
  ).toThrow(/UTC timestamp with seconds/);
  expect(() =>
    buildTimelineCandidates({
      sources: [source],
      questions: [{ ...question, asOf: incomplete }],
    }),
  ).toThrow(/UTC timestamp with seconds/);
});

test("rejects ambiguous source and question IDs", () => {
  expect(() =>
    buildTimelineCandidates({ sources: [source, source], questions: [question] }),
  ).toThrow(/Duplicate source ID/);
  expect(() =>
    buildTimelineCandidates({ sources: [source], questions: [question, question] }),
  ).toThrow(/Duplicate question ID/);
});
