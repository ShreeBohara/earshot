// The model reader on /local/timeline (Phase 7 WP1; ADR 0057), as the page shows it: the models
// this device has a key for, and a checked answer turned into what the panel says. Pure, so a node
// test covers it; the component asks through `answerOnDevice` and renders this.
//
// An answer the checks kept shows its words beside each citation's quoted words and its turn's
// time; one computed from two quoted figures is marked derived. An abstention, the model's own or
// the checks', says Earshot can't find it. A failed call says why in fixed words: never the
// provider's message, which can quote a key back.
import type { MemoryAnswer, MemoryAnswerFailure } from "@earshot/agent/memory";
import type { LlmProvider } from "@earshot/core";
import type { StoredKeyMeta } from "@earshot/keys";
import type { TimelineSource } from "@earshot/understanding/timeline";
import { choiceLabel, LLM_OPTIONS, providerChoices } from "@/lib/capture/providers";

/** What the panel says when the debriefs don't hold an answer the checks keep. */
export const NOT_FOUND = "Earshot can’t find this in these debriefs.";

/** The value of the development-only scripted model: an offline test double, no key. */
export const SCRIPTED_MODEL = "scripted";

export interface ModelChoice {
  /** A select's value: `<provider>:<key label>`, or `scripted`. */
  readonly value: string;
  readonly label: string;
  readonly provider: LlmProvider;
  readonly model: string;
  /** Which of the device's keys pays; null for the scripted model. */
  readonly keyLabel: string | null;
}

/** The models this device can ask: one per saved LLM key, then the scripted model if asked for. */
export function modelChoices(keys: readonly StoredKeyMeta[], scripted: boolean): ModelChoice[] {
  const choices: ModelChoice[] = providerChoices(keys).llm.map((choice) => ({
    value: choice.value,
    label: choiceLabel(choice),
    provider: choice.option.id,
    model: choice.option.model,
    keyLabel: choice.keyLabel,
  }));
  if (scripted) {
    const groq = LLM_OPTIONS.find((option) => option.id === "groq");
    choices.push({
      value: SCRIPTED_MODEL,
      label: "Scripted model (offline test double, no key)",
      provider: "groq",
      model: groq?.model ?? "openai/gpt-oss-120b",
      keyLabel: null,
    });
  }
  return choices;
}

export interface CitationView {
  readonly sourceId: string;
  /** Its place in the evidence list ("Source N"), or null if the list doesn't show it. */
  readonly number: number | null;
  /** The turn's own words the model quoted. */
  readonly quote: string;
  readonly recordedAt: string;
  /** `2027-01-31 23:00:00 UTC`, as the evidence list writes it. */
  readonly when: string;
}

export type ModelAnswerView =
  | {
      readonly kind: "answered";
      readonly text: string;
      readonly derived: boolean;
      readonly citations: readonly CitationView[];
      readonly meta: string;
    }
  | { readonly kind: "abstained"; readonly text: string; readonly meta: string }
  | { readonly kind: "failed"; readonly text: string; readonly meta: string };

/** A source's time as the evidence list writes it. */
export function utcWhen(recordedAt: string): string {
  const [date = "", rest = ""] = recordedAt.split("T");
  const time = rest.endsWith("Z") ? rest.slice(0, -1) : rest;
  return `${date} ${time.endsWith(".000") ? time.slice(0, -4) : time} UTC`;
}

const PROVIDER_NAMES: Readonly<Record<LlmProvider, string>> = {
  anthropic: "Anthropic",
  groq: "Groq",
};

const tokens = (n: number) => n.toLocaleString("en-US");

/** The call's numbers: which model, the tokens, and what they cost. */
export function answerMeta(result: MemoryAnswer): string {
  const model = `${PROVIDER_NAMES[result.provider]} · ${result.model}`;
  if (result.attempts === 0) return `${model} · not asked`;
  const { inputTokens, outputTokens } = result.usage;
  const calls = result.attempts === 1 ? "" : ` · ${result.attempts} calls`;
  return `${model}${calls} · ${tokens(inputTokens)} tokens in, ${tokens(outputTokens)} out · $${result.costUsd.toFixed(4)}`;
}

/** Why a call failed, in fixed words. */
export function failureText(failure: MemoryAnswerFailure): string {
  switch (failure.code) {
    case "key_rejected":
      return failure.detail === "no_key"
        ? "There’s no key for this model on this device. Add one in Settings → Keys."
        : "The provider rejected this device’s key.";
    case "rate_limited": {
      const seconds = failure.retryAfterMs ? Math.ceil(failure.retryAfterMs / 1000) : null;
      return seconds
        ? `The provider is rate limiting this key. Try again in ${seconds} s.`
        : "The provider is rate limiting this key. Try again shortly.";
    }
    case "provider_error":
      return failure.detail === "timeout"
        ? "The model didn’t answer in time."
        : "The provider failed or couldn’t be reached. Try again.";
    case "invalid_output":
      return "The model’s answer failed validation twice, so there’s nothing to show.";
    case "refused":
      return "The model declined to answer.";
    case "cancelled":
      return "The question was cancelled.";
  }
}

/**
 * What the panel shows for a result, numbering citations by the evidence list's sources. An
 * abstention says `notFound` (the account pages say "your debriefs").
 */
export function modelAnswerView(
  result: MemoryAnswer,
  rows: readonly TimelineSource[],
  notFound: string = NOT_FOUND,
): ModelAnswerView {
  const meta = answerMeta(result);
  if (result.failure || !result.answer) {
    return {
      kind: "failed",
      text: result.failure ? failureText(result.failure) : "The model couldn’t answer.",
      meta,
    };
  }
  const answer = result.answer;
  if (answer.status !== "answered" || answer.answer === null) {
    return { kind: "abstained", text: notFound, meta };
  }
  const byId = new Map(rows.map((row, i) => [row.id, { row, number: i + 1 }]));
  return {
    kind: "answered",
    text: answer.answer,
    derived: answer.derived,
    citations: answer.citations.map((citation) => {
      const shown = byId.get(citation.sourceId);
      const recordedAt = shown?.row.recordedAt ?? "";
      return {
        sourceId: citation.sourceId,
        number: shown?.number ?? null,
        quote: citation.quote,
        recordedAt,
        when: recordedAt ? utcWhen(recordedAt) : "",
      };
    }),
    meta,
  };
}
