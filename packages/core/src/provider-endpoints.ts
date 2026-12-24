// Every address outside Earshot that its browser code may call with a person's AI key, by provider.
//
// This is the one list (docs/adr/0074). The provider code takes its addresses from here, and so
// does the pages' Content Security Policy (apps/web/lib/security/policy.ts), which has the browser
// refuse any other. So a new provider, or a new call to one we have, starts with a line here. For a
// provider people can add a key for (apps/web/lib/keys/offered.ts), the policy opens it by itself.
//
// An address is the whole path a call goes to, without its query. No imports: `proxy.ts` loads this
// for every page. A module that the edge Worker loads too reads this list inside functions only, or
// the addresses end up in its bundle, and its build refuses them.
export const PROVIDER_ENDPOINTS = {
  openai: {
    models: "https://api.openai.com/v1/models",
  },
  anthropic: {
    models: "https://api.anthropic.com/v1/models",
    messages: "https://api.anthropic.com/v1/messages",
  },
  gemini: {
    models: "https://generativelanguage.googleapis.com/v1beta/models",
  },
  groq: {
    models: "https://api.groq.com/openai/v1/models",
    chat: "https://api.groq.com/openai/v1/chat/completions",
    transcriptions: "https://api.groq.com/openai/v1/audio/transcriptions",
  },
  deepgram: {
    listen: "https://api.deepgram.com/v1/listen",
    nova3Stream: "wss://api.deepgram.com/v1/listen",
    fluxStream: "wss://api.deepgram.com/v2/listen",
  },
  assemblyai: {
    transcripts: "https://api.assemblyai.com/v2/transcript",
    token: "https://streaming.assemblyai.com/v3/token",
    stream: "wss://streaming.assemblyai.com/v3/ws",
  },
  speechmatics: {
    jobs: "https://asr.api.speechmatics.com/v2/jobs",
  },
} as const satisfies Readonly<
  Record<string, Readonly<Record<string, `https://${string}` | `wss://${string}`>>>
>;

export type EndpointProvider = keyof typeof PROVIDER_ENDPOINTS;

/** Every address of `provider`: what its keys may be sent to, and nothing else. */
export function providerEndpoints(provider: EndpointProvider): readonly string[] {
  return Object.values(PROVIDER_ENDPOINTS[provider]);
}
