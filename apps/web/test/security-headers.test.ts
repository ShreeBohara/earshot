import { readFileSync } from "node:fs";
import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import type { Mode } from "@/lib/auth/mode";
import { headerRules, POLICY_HEADER, securityHeaders } from "@/lib/security/headers";
import { DATA_POLICY } from "@/lib/security/policy";

async function answer(path: string, mode: Mode = "production") {
  const { headers } = await unstable_getResponseFromNextConfig({
    url: `https://earshot.example${path}`,
    nextConfig: { headers: async () => headerRules(mode) },
  });
  return headers;
}

describe("next.config.ts's headers", () => {
  it.each(["/", "/demo", "/settings/keys", "/no/such/page", "/api/health"])(
    "sends the security headers with %s",
    async (path) => {
      const headers = await answer(path);
      expect(Object.fromEntries(headers)).toMatchObject({
        "x-content-type-options": "nosniff",
        "referrer-policy": "same-origin",
        "x-frame-options": "DENY",
        "cross-origin-opener-policy": "same-origin",
        "cross-origin-resource-policy": "same-origin",
        "strict-transport-security": "max-age=31536000",
      });
      expect(headers.get("permissions-policy")).toContain("microphone=(self)");
      expect(headers.get("permissions-policy")).toContain("camera=()");
    },
  );

  // OpenNext lets next.config.ts win over proxy.ts: a policy for pages here would replace the one
  // with the nonce, and no page would run its scripts.
  it("sends a policy with API answers and leaves a page's to proxy.ts", async () => {
    for (const path of ["/api", "/api/health", "/api/auth/get-session", "/api/no/such/route"])
      expect((await answer(path)).get(POLICY_HEADER), path).toBe(DATA_POLICY);
    for (const path of ["/", "/demo", "/sign-in", "/settings/keys", "/apiary"])
      expect((await answer(path)).get(POLICY_HEADER), path).toBeNull();
  });

  it("keeps every page out of search results, and lets crawlers in to read that", async () => {
    for (const path of ["/", "/demo", "/sign-in", "/no/such/page"])
      expect((await answer(path)).get("x-robots-tag"), path).toBe("noindex");
    const robots = readFileSync(new URL("../public/robots.txt", import.meta.url), "utf8");
    expect(robots).toContain("User-agent: *\nAllow: /\n");
    expect(robots).not.toMatch(/^Disallow/m);
  });

  it("asks for https only outside next dev", async () => {
    expect((await answer("/", "development")).get("strict-transport-security")).toBeNull();
  });
});

// Cloudflare serves the files in public/ and Next's static files without running the Worker.
it("sends the same headers with static files", () => {
  const file = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
  const [path, ...headers] = file
    .split("\n")
    .filter((line) => line.trim() && !line.startsWith("#"));
  expect(path).toBe("/*");
  expect(headers.map((line) => line.trim())).toEqual(
    [...securityHeaders("production"), { key: POLICY_HEADER, value: DATA_POLICY }].map(
      ({ key, value }) => `${key}: ${value}`,
    ),
  );
});
