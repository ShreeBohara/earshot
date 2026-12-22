import { PROVIDER_IDS } from "@earshot/keys";
import { describe, expect, it } from "vitest";
import { hasKeyFor, nextProvider, OFFERED_PROVIDERS, unusedKeyNote } from "@/lib/keys/needs";

const keys = (...providers: string[]) => providers.map((provider) => ({ provider }));

describe("the two keys a debrief needs", () => {
  it("asks for the first one that's missing, speech before the model", () => {
    expect(nextProvider([])).toBe("deepgram");
    expect(nextProvider(keys("groq"))).toBe("deepgram");
    expect(nextProvider(keys("deepgram"))).toBe("groq");
    expect(nextProvider(keys("deepgram", "anthropic"))).toBeNull();
    // Neither of these can run a debrief.
    expect(nextProvider(keys("assemblyai", "openai"))).toBe("deepgram");
    expect(hasKeyFor("stt", keys("assemblyai"))).toBe(false);
  });

  it("offers only providers the app can use, each with a secure link to its keys", () => {
    expect(OFFERED_PROVIDERS.map(({ id }) => id)).toEqual(["deepgram", "groq", "anthropic"]);
    for (const { keyUrl } of OFFERED_PROVIDERS) expect(keyUrl).toMatch(/^https:\/\//);
  });

  it("says in one line why any other saved key isn't used", () => {
    for (const id of PROVIDER_IDS) {
      const offered = OFFERED_PROVIDERS.some((provider) => provider.id === id);
      if (offered) expect(unusedKeyNote(id)).toBeNull();
      else expect(unusedKeyNote(id)).toMatch(/^Not used: .+\.$/);
    }
    expect(unusedKeyNote("assemblyai")).toContain("AssemblyAI doesn’t let a browser");
  });
});
