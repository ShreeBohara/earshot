import { answerTimeline, isTimelineInstant } from "@earshot/understanding/timeline";
import { z } from "zod";

const nonblank = z.string().refine((value) => value.trim().length > 0, "Expected nonblank text");
const instant = z.string().refine(isTimelineInstant, "Expected a UTC timestamp with seconds");
const uniqueIds = (rows: { id: string }[]) =>
  new Set(rows.map(({ id }) => id)).size === rows.length;
const inputSchema = z.object({
  sources: z
    .array(
      z.object({
        id: nonblank,
        accountId: nonblank,
        sessionId: nonblank,
        utteranceId: nonblank,
        recordedAt: instant,
        text: nonblank,
      }),
    )
    .refine(uniqueIds, "Duplicate source ID"),
  questions: z
    .array(
      z.object({
        id: nonblank,
        accountId: nonblank,
        asOf: instant,
        prompt: nonblank,
      }),
    )
    .refine(uniqueIds, "Duplicate question ID"),
});

export function buildTimelineCandidates(input: unknown) {
  // Zod strips extra keys on sources and questions. A question's ID labels the output row.
  const { sources, questions } = inputSchema.parse(input);
  return questions.map(({ id, accountId, asOf, prompt }) => ({
    questionId: id,
    ...answerTimeline(sources, { accountId, asOf, prompt }),
  }));
}
