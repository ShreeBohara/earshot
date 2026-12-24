import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type EndpointProvider,
  PROVIDER_ENDPOINTS,
  providerEndpoints,
} from "@earshot/core/provider-endpoints";
import { PROVIDER_IDS } from "@earshot/keys";
import { getScriptNonceFromHeader } from "next/dist/server/app-render/get-script-nonce-from-header";
import { describe, expect, it } from "vitest";
import { LLM_OPTIONS, STT_OPTIONS } from "@/lib/capture/providers";
import { OFFERED_PROVIDERS } from "@/lib/keys/offered";
import { DATA_POLICY, type PagePolicyOptions, pagePolicy } from "@/lib/security/policy";
import { browserRequests, speechSockets } from "../scripts/provider-access";

const NONCE = "bm90LXJlYWxseS1yYW5kb20=";
const EDGE = "https://earshot-edge.example.workers.dev";

const policy = (options: Partial<PagePolicyOptions> = {}) =>
  pagePolicy({ nonce: NONCE, env: { EDGE_PUBLIC_URL: EDGE }, mode: "production", ...options });

/** The policy as a browser reads it: sources by directive, where a repeated directive is ignored. */
function parse(value: string): Map<string, string[]> {
  const directives = new Map<string, string[]>();
  for (const directive of value.split(";")) {
    const [name = "", ...sources] = directive.trim().split(/\s+/);
    expect(directives.has(name), `${name} is there twice`).toBe(false);
    directives.set(name, sources);
  }
  return directives;
}

/** Whether `connect-src` allows a call: the same scheme and host, and the exact path if it has one. */
function allowsCall(value: string, address: string): boolean {
  const url = new URL(address);
  return (parse(value).get("connect-src") ?? []).some((source) => {
    if (source === "'self'") return false;
    const allowed = new URL(source);
    return (
      allowed.origin === url.origin &&
      (allowed.pathname === "/" || allowed.pathname === url.pathname)
    );
  });
}

/** Outside addresses in the code that no page calls, so the policy doesn't need them. */
const NOT_CALLED_BY_A_PAGE = new Set([
  // Where a person goes.
  "https://app.hubspot.com",
  "https://app.hubspot.com/oauth/authorize",
  "https://console.deepgram.com/",
  "https://console.groq.com/keys",
  "https://github.com/ShreeBohara/earshot",
  "https://platform.claude.com/settings/keys",
  // What the server calls.
  "https://api.attio.com",
  "https://api.hubapi.com",
  "https://api.hubapi.com/oauth/2026-09/token",
  "https://api.resend.com/emails",
  "https://edge/health",
  // What the AI SDK builds its addresses from. packages/agent/src/direct.ts sends only to listed ones.
  "https://api.anthropic.com/v1",
  "https://api.groq.com/openai/v1",
  "https://gateway.ai.cloudflare.com/v1/",
  // Made up.
  "https://crm.example.com",
  "https://earshot.invalid",
]);

const REPO = fileURLToPath(new URL("../../../", import.meta.url));

/** Every outside address written in code a page could run, with the file it's in. */
function addressesInCode(): { file: string; address: string }[] {
  return globSync(
    [
      "apps/web/{app,components,lib}/**/*.{ts,tsx}",
      "packages/{agent,core,events,keys,ui,understanding,voice}/src/**/*.{ts,tsx}",
    ],
    { cwd: REPO, exclude: (name) => /(?:^|\/)(?:dev|testing)$|\.stories\.tsx$/.test(String(name)) },
  ).flatMap((file) => {
    const code = readFileSync(`${REPO}${file}`, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    return [...code.matchAll(/["'`]((?:https|wss):\/\/[^"'`$\s]+)/g)].map(([, address = ""]) => ({
      file,
      address,
    }));
  });
}

describe("a page's Content Security Policy", () => {
  it("allows every provider address the app calls", async () => {
    const called = [...(await browserRequests()), ...(await speechSockets())];
    expect(called.length).toBeGreaterThan(5);
    for (const { use, url } of called) expect(allowsCall(policy(), url), use).toBe(true);
  });

  // Without these two, somebody could add a provider, see it work under a looser policy or a faked
  // one, and learn from a person's debrief that built pages refuse it.
  it("has every provider a person can pick among the ones it opens", () => {
    const offered = new Set<string>(OFFERED_PROVIDERS.map(({ id }) => id));
    for (const { id, keyProvider } of [...STT_OPTIONS, ...LLM_OPTIONS])
      expect(offered.has(keyProvider), `${id} needs a ${keyProvider} key`).toBe(true);
  });

  it("knows every outside address in the code", () => {
    const listed = new Set(
      (Object.keys(PROVIDER_ENDPOINTS) as EndpointProvider[]).flatMap(providerEndpoints),
    );
    const found = addressesInCode();
    expect(found.length).toBeGreaterThan(20);
    expect(
      found
        .filter(({ address }) => !listed.has(address) && !NOT_CALLED_BY_A_PAGE.has(address))
        .map(({ file, address }) => `${file}: ${address}`),
      "Does a page call it? Then it belongs in packages/core/src/provider-endpoints.ts, or the browser will refuse it. If not, add it to NOT_CALLED_BY_A_PAGE.",
    ).toEqual([]);
  });

  it("opens every address of the providers offered, and none of the others", () => {
    const offered = new Set<string>(OFFERED_PROVIDERS.map(({ id }) => id));
    for (const id of PROVIDER_IDS)
      for (const address of providerEndpoints(id))
        expect(allowsCall(policy(), address), address).toBe(offered.has(id));
  });

  it("allows nothing else at those providers, and no other site", () => {
    for (const address of [
      "https://api.groq.com/openai/v1/files",
      "https://api.anthropic.com/v1/files",
      "https://api.deepgram.com/v1/projects",
      "https://attacker.example/",
    ])
      expect(allowsCall(policy(), address), address).toBe(false);
  });

  it("allows the edge Worker's socket, and only at the address in the settings", () => {
    expect(allowsCall(policy(), "wss://earshot-edge.example.workers.dev/v1/sessions/x")).toBe(true);
    expect(allowsCall(policy(), "wss://other-edge.example.workers.dev/v1/sessions/x")).toBe(false);
    expect(allowsCall(policy({ mode: "development", env: {} }), "ws://localhost:8787/")).toBe(true);
  });

  it("leaves the edge Worker out when its address is missing or unusable, and says no more", () => {
    for (const env of [
      {},
      { EDGE_PUBLIC_URL: "not a url" },
      { EDGE_PUBLIC_URL: "http://edge.example" },
      // A value that would close the directive and open another.
      { EDGE_PUBLIC_URL: "https://edge.example; script-src *" },
    ]) {
      const value = policy({ env });
      expect(value).not.toContain("edge.example");
      expect(value).toBe(policy({ env: {} }));
    }
  });

  it("runs only Earshot's own scripts, and inline ones only with the nonce", () => {
    const directives = parse(policy());
    expect(directives.get("script-src")).toEqual([
      "'self'",
      `'nonce-${NONCE}'`,
      "'wasm-unsafe-eval'",
    ]);
    expect(directives.get("script-src-attr")).toEqual(["'none'"]);
    expect(directives.get("worker-src")).toEqual(["'none'"]);
    expect(directives.get("base-uri")).toEqual(["'none'"]);
    expect(directives.get("default-src")).toEqual(["'none'"]);
    expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
    expect(directives.get("form-action")).toEqual(["'self'"]);
  });

  it("allows eval only under next dev, and opens nothing else there", () => {
    expect(policy()).not.toContain("'unsafe-eval'");
    const development = policy({ mode: "development" });
    expect(development.replace(" 'unsafe-eval'", "")).toBe(policy());
  });

  it("has no wildcard, whole scheme, or inline script in any directive", () => {
    for (const mode of ["production", "development"] as const) {
      for (const [name, sources] of parse(policy({ mode }))) {
        for (const source of sources) {
          expect(source, name).not.toMatch(/\*|^[a-z]+:$/);
          if (source === "'unsafe-inline'") expect(name).toBe("style-src");
        }
      }
    }
  });

  it("keeps the nonce where Next.js looks for the one to put on its own scripts", () => {
    expect(getScriptNonceFromHeader(policy())).toBe(NONCE);
    expect(getScriptNonceFromHeader(policy({ mode: "development" }))).toBe(NONCE);
  });
});

it("lets an API answer or a static file do nothing if it's opened as a page", () => {
  for (const [name, sources] of parse(DATA_POLICY)) expect(sources, name).toEqual(["'none'"]);
  expect([...parse(DATA_POLICY).keys()]).toEqual(
    expect.arrayContaining(["default-src", "base-uri", "form-action", "frame-ancestors"]),
  );
});
