// Browser-direct provider calls (ADR 0048): the device sends a request only to its provider's one
// endpoint, with no redirects, no cookies, no cache and no referrer, and Anthropic's header for
// direct browser access. `deviceModelCall` and the memory reader's device wrapper share it.
import type { LlmProvider } from "@earshot/core";
import { PROVIDER_ENDPOINTS } from "@earshot/core/provider-endpoints";

/** The one URL each provider's device calls may reach. */
export const DIRECT_ENDPOINTS: Readonly<Record<LlmProvider, string>> = {
  anthropic: PROVIDER_ENDPOINTS.anthropic.messages,
  groq: PROVIDER_ENDPOINTS.groq.chat,
};

/** A `fetch` that sends only to `provider`'s endpoint, by the browser-direct rules. */
export function directProviderFetch(provider: LlmProvider, upstream: typeof fetch): typeof fetch {
  const endpoint = DIRECT_ENDPOINTS[provider];
  return (url, init) => {
    const request = new Request(url, init);
    if (request.url !== endpoint) throw new Error("Unexpected device model endpoint");
    if (provider === "anthropic")
      request.headers.set("anthropic-dangerous-direct-browser-access", "true");
    return upstream(request, {
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      mode: "cors",
    });
  };
}
