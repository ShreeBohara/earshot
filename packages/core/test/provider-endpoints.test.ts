import { describe, expect, it } from "vitest";
import {
  type EndpointProvider,
  PROVIDER_ENDPOINTS,
  providerEndpoints,
} from "../src/provider-endpoints";

describe("the provider address list", () => {
  const all = (Object.keys(PROVIDER_ENDPOINTS) as EndpointProvider[]).flatMap(providerEndpoints);

  // The pages' Content Security Policy takes each one as written. There, a trailing slash would
  // open every path under it, and a wildcard every host.
  it.each(all)("%s is one exact address over an encrypted connection", (address) => {
    const url = new URL(address);
    expect(["https:", "wss:"]).toContain(url.protocol);
    expect(`${url.origin}${url.pathname}`).toBe(address);
    expect(address).not.toMatch(/\/$|[*;,\s'"]/);
  });

  it("gives a provider only its own", () => {
    expect(providerEndpoints("groq")).toEqual([
      "https://api.groq.com/openai/v1/models",
      "https://api.groq.com/openai/v1/chat/completions",
      "https://api.groq.com/openai/v1/audio/transcriptions",
    ]);
  });
});
