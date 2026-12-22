import { z } from "zod";

/**
 * The rule a model's answer broke. Fixed codes only, so a rejection never holds a word the rep
 * said or the model wrote.
 */
export const ModelRejectionRule = z.enum([
  /** The reply had no tool call. */
  "no_call",
  /** The call's arguments weren't JSON. */
  "not_json",
  /** The output was cut off at the token limit. */
  "truncated",
  /** The provider refused the call against the schema, and its arguments couldn't be read back. */
  "schema_mismatch",
  /** A required field was absent. */
  "missing",
  "wrong_type",
  /** A field the schema doesn't have; its name isn't kept, since the model made it up. */
  "unknown_field",
  /** Not one of the values the schema lists, a proposal type for one. */
  "not_allowed",
  "too_long",
  "too_many",
  /** Not a calendar date as YYYY-MM-DD. */
  "bad_date",
  /** Not a time as HH:MM. */
  "bad_time",
  /** Not a finite, non-negative number. */
  "bad_number",
  "other",
]);
export type ModelRejectionRule = z.infer<typeof ModelRejectionRule>;

/** Where in the answer: the tool schema's own field names, and nothing else can match. */
export const MODEL_REJECTION_FIELD =
  /^(?:proposals|type|fields|target(?:\.(?:quote|kind|company(?:\.quote)?))?|(?:body|title|dueDate|name|company|email|phone|stage|amount|closeDate|text|counterpart|date|time|attendees)(?:\.(?:value|quote))?)$/;

/** The most rejections one turn keeps. */
export const MAX_MODEL_REJECTIONS = 12;

/** Why one of a turn's model answers was rejected: the field and the rule, never any words. */
export const ModelRejection = z
  .strictObject({
    /** Which of the turn's LLM calls it was, from 1. */
    attempt: z.int().min(1).max(6),
    /** Whether the provider refused the answer (Groq's `tool_use_failed`) or Earshot's check did. */
    by: z.enum(["provider", "earshot"]),
    /** The field, such as `dueDate.value`; null when the answer as a whole was at fault. */
    field: z.string().regex(MODEL_REJECTION_FIELD).nullable(),
    rule: ModelRejectionRule,
  })
  .meta({ title: "ModelRejection" });
export type ModelRejection = z.infer<typeof ModelRejection>;
