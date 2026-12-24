// The AI providers people can add a key for. Adding one here opens its addresses to the browser too:
// proxy.ts reads this list for every page's Content Security Policy (../security/policy.ts), so the
// file imports only types.
import type { ProviderId } from "@earshot/keys";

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
