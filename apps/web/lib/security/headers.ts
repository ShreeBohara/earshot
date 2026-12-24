// The security headers on every response, and where each kind of response gets them (docs/adr/0074):
//
// - Pages: next.config.ts sends SECURITY_HEADERS, and proxy.ts the policy, which has a nonce.
// - API answers: next.config.ts sends both, since their policy never changes.
// - Static files: Cloudflare serves them without running the Worker, so public/_headers sends both.
//   test/security-headers.test.ts keeps that file the same as this list.
//
// OpenNext lets next.config.ts win over proxy.ts, so the policy of a page is only set in proxy.ts.
import type { NextConfig } from "next";
import type { Mode } from "../auth/mode";
import { DATA_POLICY } from "./policy";

export const POLICY_HEADER = "Content-Security-Policy";

/**
 * What a page could ask the person for. Only Earshot's own pages may, and only the microphone.
 * Bluetooth isn't here: Chrome on Linux doesn't know the name, and logs an error on every page.
 */
const PERMISSIONS = [
  "microphone=(self)",
  "camera=()",
  "display-capture=()",
  "geolocation=()",
  "hid=()",
  "midi=()",
  "payment=()",
  "serial=()",
  "usb=()",
];

type Header = { readonly key: string; readonly value: string };

export function securityHeaders(mode: Mode): readonly Header[] {
  return [
    // The browser goes by the type we send, so nothing that isn't a script can be run as one.
    { key: "X-Content-Type-Options", value: "nosniff" },
    // Other sites don't learn which page a link was on. Our own requests keep it.
    { key: "Referrer-Policy", value: "same-origin" },
    // `frame-ancestors` for browsers that don't know it.
    { key: "X-Frame-Options", value: "DENY" },
    // No other site can hold on to a window of ours, or load our files into its pages.
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
    { key: "Permissions-Policy", value: PERMISSIONS.join(", ") },
    // For a year, this address only over https. Not its subdomains, which may not be ours to say.
    ...(mode === "production"
      ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]
      : []),
  ];
}

/**
 * Keeps every page out of search results while only invited people can join. public/robots.txt has
 * to let crawlers in for that: they read this on a page, and can list one they may not open. Take it
 * out when people should find Earshot.
 */
const UNLISTED: Header = { key: "X-Robots-Tag", value: "noindex" };

type HeaderRules = Awaited<ReturnType<NonNullable<NextConfig["headers"]>>>;

/** next.config.ts's `headers()`. */
export function headerRules(mode: Mode): HeaderRules {
  return [
    { source: "/:path*", headers: [...securityHeaders(mode), UNLISTED] },
    { source: "/api/:path*", headers: [{ key: POLICY_HEADER, value: DATA_POLICY }] },
  ];
}
