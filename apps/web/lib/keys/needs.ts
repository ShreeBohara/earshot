// What a debrief needs from the keys on this device: one speech key and one model key (Settings →
// Keys, the capture screen's notice). Only these providers are offered for new keys. A key saved
// for another provider stays listed and removable, with a line on why it isn't used.
import { PROVIDERS, type ProviderId } from "@earshot/keys";

export type KeyNeed = "stt" | "llm";

export interface OfferedProvider {
  readonly id: ProviderId;
  readonly need: KeyNeed;
  /** Where the provider lists and creates keys. */
  readonly keyUrl: string;
}

/** The providers a debrief runs on, in the order the add form offers them. */
export const OFFERED_PROVIDERS: readonly OfferedProvider[] = [
  { id: "deepgram", need: "stt", keyUrl: "https://console.deepgram.com/" },
  { id: "groq", need: "llm", keyUrl: "https://console.groq.com/keys" },
  { id: "anthropic", need: "llm", keyUrl: "https://platform.claude.com/settings/keys" },
];

export interface NeedCopy {
  readonly need: KeyNeed;
  readonly title: string;
  readonly body: string;
}

export const KEY_NEEDS: readonly NeedCopy[] = [
  { need: "stt", title: "A speech key", body: "Deepgram turns what you say into text." },
  {
    need: "llm",
    title: "A model key",
    body: "Groq or Anthropic reads the text and suggests CRM changes. One is enough, and Groq has a free plan.",
  },
];

type Slot = { readonly provider: string };

export function providersFor(need: KeyNeed): readonly OfferedProvider[] {
  return OFFERED_PROVIDERS.filter((provider) => provider.need === need);
}

/** Whether these keys cover one of a debrief's two needs. */
export function hasKeyFor(need: KeyNeed, keys: readonly Slot[]): boolean {
  return providersFor(need).some(({ id }) => keys.some((key) => key.provider === id));
}

/** The provider to add next: the first one that covers a missing need, or null with both covered. */
export function nextProvider(keys: readonly Slot[]): ProviderId | null {
  const missing = KEY_NEEDS.find(({ need }) => !hasKeyFor(need, keys));
  return missing ? (providersFor(missing.need)[0]?.id ?? null) : null;
}

/** Why a saved key isn't used, or null when debriefs can run on it. */
export function unusedKeyNote(provider: ProviderId): string | null {
  if (OFFERED_PROVIDERS.some(({ id }) => id === provider)) return null;
  if (provider === "assemblyai")
    return "Not used: AssemblyAI doesn’t let a browser start live transcription. Debriefs use Deepgram.";
  return `Not used: debriefs don’t run on ${PROVIDERS[provider].name}. They need Deepgram, plus Groq or Anthropic.`;
}
