import { z } from "zod";

const text = z.string().refine((value) => value.trim().length > 0, "Expected nonblank text");
const instant = z.iso.datetime().refine((value) => Number.isFinite(Date.parse(value)));
const ids = z
  .array(text)
  .refine((values) => new Set(values).size === values.length, "Duplicate ID");
const sourceSchema = z.strictObject({
  id: text,
  accountId: text,
  sessionId: z.uuid(),
  utteranceId: z.uuid(),
  recordedAt: instant,
  text,
});
const questionSchema = z.strictObject({
  id: text,
  accountId: text,
  asOf: instant,
  prompt: text,
  expected: z.strictObject({ answer: text.nullable(), support: z.array(ids) }),
});
const fixtureSchema = z.strictObject({
  version: z.literal(1),
  sources: z.array(sourceSchema).min(1),
  questions: z.array(questionSchema).min(1),
});
const candidateSchema = z.array(
  z.strictObject({ questionId: text, answer: text.nullable(), citations: ids }),
);

type Source = z.infer<typeof sourceSchema>;
type Question = z.infer<typeof questionSchema>;

function uniqueMap<T>(values: T[], key: (value: T) => string) {
  const map = new Map<string, T>();
  for (const value of values) {
    const id = key(value);
    if (map.has(id)) throw new Error(`Duplicate ID: ${id}`);
    map.set(id, value);
  }
  return map;
}

// Date.parse truncates fractional seconds after the third digit.
function after(left: string, right: string): boolean {
  const delta = Date.parse(left) - Date.parse(right);
  if (delta !== 0) return delta > 0;
  const fraction = (value: string) => value.split(".")[1]?.slice(0, -1) ?? "";
  const a = fraction(left);
  const b = fraction(right);
  const width = Math.max(a.length, b.length);
  return a.padEnd(width, "0") > b.padEnd(width, "0");
}

function unavailable(id: string, sources: Map<string, Source>, question: Question) {
  const source = sources.get(id);
  if (!source) return "unknown source";
  if (source.accountId !== question.accountId) return "different account";
  if (after(source.recordedAt, question.asOf)) return "future source";
  return undefined;
}

export function readFixture(input: unknown) {
  const { sources, questions } = fixtureSchema.parse(input);
  const sourceMap = uniqueMap(sources, (source) => source.id);
  const questionMap = uniqueMap(questions, (question) => question.id);
  uniqueMap(
    sources,
    (source) => `${source.sessionId.toLowerCase()}/${source.utteranceId.toLowerCase()}`,
  );
  const accounts = new Set(sources.map((source) => source.accountId));
  for (const question of questions) {
    if (!accounts.has(question.accountId)) throw new Error(`${question.id}: unknown account`);
    const { answer, support } = question.expected;
    if ((answer === null) !== (support.length === 0)) {
      throw new Error(`${question.id}: only a known answer takes support`);
    }
    for (const set of support) {
      if (!set.length) throw new Error(`${question.id}: empty evidence set`);
      for (const id of set) {
        const reason = unavailable(id, sourceMap, question);
        if (reason) throw new Error(`${question.id}: ${id} (${reason})`);
      }
    }
  }
  return { sources: sourceMap, questions: questionMap };
}

function normalize(answer: string | null) {
  return answer?.trim().replace(/\s+/gu, " ").toLowerCase() ?? null;
}

export function scoreAnswers(fixture: ReturnType<typeof readFixture>, input: unknown) {
  const answers = uniqueMap(candidateSchema.parse(input), (row) => row.questionId);
  for (const id of answers.keys()) {
    if (!fixture.questions.has(id)) throw new Error(`Unknown question: ${id}`);
  }
  const failures: { questionId: string; reasons: string[] }[] = [];
  let supportedKnown = 0;
  let known = 0;
  for (const question of fixture.questions.values()) {
    const { answer, support } = question.expected;
    if (answer !== null) known++;
    const row = answers.get(question.id);
    const reasons: string[] = [];
    if (!row) reasons.push("missing answer");
    else {
      if (normalize(row.answer) !== normalize(answer)) reasons.push("incorrect answer");
      const allowed = new Set(support.flat());
      const cited = new Set(row.citations);
      for (const id of cited) {
        const reason = unavailable(id, fixture.sources, question);
        if (reason) reasons.push(`${id}: ${reason}`);
        else if (!allowed.has(id)) reasons.push(`${id}: unsupported citation`);
      }
      if (answer !== null && !support.some((set) => set.every((id) => cited.has(id)))) {
        reasons.push("incomplete evidence");
      }
    }
    if (reasons.length) failures.push({ questionId: question.id, reasons });
    else if (answer !== null) supportedKnown++;
  }
  const total = fixture.questions.size;
  return {
    submitted: answers.size,
    total,
    correct: total - failures.length,
    supportedKnown,
    known,
    failures,
  };
}
