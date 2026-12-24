import { getRedirectUrl, unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { PATHNAME_HEADER } from "@/lib/auth/redirects";
import { POLICY_HEADER, securityHeaders } from "@/lib/security/headers";
import { NONCE_HEADER } from "@/lib/security/nonce";
import { pagePolicy } from "@/lib/security/policy";
import { config, proxy } from "@/proxy";

const ORIGIN = "http://localhost:3000";
const env = { EDGE_PUBLIC_URL: "https://earshot-edge.example.workers.dev" };

vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => ({ env }) }));

function request(
  path: string,
  cookies: Record<string, string> = {},
  headers: Record<string, string> = {},
) {
  const cookie = Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
  return new NextRequest(`${ORIGIN}${path}`, {
    headers: { ...headers, ...(cookie ? { cookie } : {}) },
  });
}

/** What the page will see as the request's header `name`, after the proxy. */
const forwarded = (response: Response, name: string) =>
  response.headers.get(`x-middleware-request-${name.toLowerCase()}`);

describe("proxy.ts", () => {
  it("redirects signed-out requests for signed-in pages to /sign-in, keeping the destination", () => {
    for (const path of ["/home", "/onboarding", "/settings/account", "/settings/keys?tab=x"]) {
      const response = proxy(request(path));
      expect(response.status, path).toBe(307);
      const target = new URL(getRedirectUrl(response) ?? "");
      expect(target.pathname).toBe("/sign-in");
      expect(target.searchParams.get("next")).toBe(path);
    }
  });

  it("lets requests with a session cookie through, without vouching for it", () => {
    for (const name of ["earshot.session_token", "__Secure-earshot.session_token"]) {
      const response = proxy(request("/settings/account", { [name]: "anything" }));
      expect(getRedirectUrl(response)).toBeNull();
      expect(response.headers.get("x-middleware-next")).toBe("1");
      // The page learns its own path, for a redirect back after sign-in if the session is invalid.
      expect(forwarded(response, PATHNAME_HEADER)).toBe("/settings/account");
    }
  });

  it("ignores other cookies", () => {
    const response = proxy(request("/home", { "better-auth.session_token": "x", other: "y" }));
    expect(response.status).toBe(307);
  });

  it("lets signed-out visitors open the public pages", () => {
    for (const path of ["/", "/sign-in?next=/home", "/demo", "/homepage", "/no/such/page"]) {
      const response = proxy(request(path));
      expect(getRedirectUrl(response), path).toBeNull();
      expect(response.headers.get("x-middleware-next")).toBe("1");
    }
  });

  it("gives each response its own nonce: in its policy, and to the page", () => {
    const nonces = ["/", "/demo", "/demo"].map((path) => {
      const response = proxy(request(path));
      const nonce = forwarded(response, NONCE_HEADER) ?? "";
      expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
      const policy = pagePolicy({ nonce, env, mode: "production" });
      expect(response.headers.get(POLICY_HEADER)).toBe(policy);
      // Next.js reads the nonce for its own scripts from the request's copy.
      expect(forwarded(response, POLICY_HEADER)).toBe(policy);
      return nonce;
    });
    expect(new Set(nonces).size).toBe(3);
  });

  it("takes neither the nonce nor the policy from the client", () => {
    const response = proxy(
      request("/", {}, { [NONCE_HEADER]: "chosen", [POLICY_HEADER]: "script-src 'nonce-chosen'" }),
    );
    expect(forwarded(response, NONCE_HEADER)).not.toBe("chosen");
    expect(forwarded(response, POLICY_HEADER)).toBe(response.headers.get(POLICY_HEADER));
    expect(response.headers.get(POLICY_HEADER)).not.toContain("chosen");
  });

  it("sends the security headers with its own redirects", () => {
    const { headers } = proxy(request("/home"));
    for (const { key, value } of securityHeaders("production"))
      expect(headers.get(key), key).toBe(value);
  });

  it("runs on every page, prefetched ones too, and not on API routes or static files", () => {
    const runsOn = (url: string, headers = {}) =>
      unstable_doesMiddlewareMatch({ config, url, headers });
    for (const url of [
      "/",
      "/home",
      "/inbox",
      "/settings/keys",
      "/accounts/123",
      "/sign-in",
      "/demo",
      "/design",
      "/pilot",
      "/apiary",
      "/no/such/page",
    ]) {
      expect(runsOn(url), url).toBe(true);
      expect(runsOn(url, { purpose: "prefetch", "next-router-prefetch": "1" }), url).toBe(true);
    }
    for (const url of [
      "/api",
      "/api/auth/get-session",
      "/api/health",
      "/_next/static/chunks/main.js",
    ]) {
      expect(runsOn(url), url).toBe(false);
    }
  });
});
