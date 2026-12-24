import { getCloudflareContext } from "@opennextjs/cloudflare";
import { type NextRequest, NextResponse } from "next/server";
import { hasSessionCookie } from "@/lib/auth/cookies";
import { MODE } from "@/lib/auth/mode";
import { PATHNAME_HEADER } from "@/lib/auth/redirects";
import { POLICY_HEADER, securityHeaders } from "@/lib/security/headers";
import { NONCE_HEADER, newNonce } from "@/lib/security/nonce";
import { pagePolicy } from "@/lib/security/policy";

const SIGNED_IN_PAGES = /^\/(?:home|inbox|onboarding|settings)(?:\/|$)/;

/**
 * Runs before every page, for two things.
 *
 * Its Content Security Policy (docs/adr/0074). Each response gets a new nonce: on the response, so
 * the browser runs only the inline scripts that carry it, and on the request, where Next.js looks
 * for the one to put on its own scripts and app/layout.tsx for the theme's.
 *
 * And optimistic redirects. A request for a signed-in page without a session cookie goes straight
 * to /sign-in instead of rendering first. The cookie isn't verified here, and nothing is granted:
 * every page, action, and route checks the session itself in the data layer (lib/auth/viewer.ts),
 * so a forged or stale cookie gets no further than that check.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (SIGNED_IN_PAGES.test(pathname) && !hasSessionCookie(request.cookies)) {
    const signIn = new URL("/sign-in", request.url);
    signIn.searchParams.set("next", `${pathname}${search}`);
    const redirect = NextResponse.redirect(signIn);
    // On Cloudflare a redirect from here gets no headers from next.config.ts.
    for (const { key, value } of securityHeaders(MODE)) redirect.headers.set(key, value);
    return redirect;
  }

  const nonce = newNonce();
  const policy = pagePolicy({ nonce, env: getCloudflareContext().env, mode: MODE });
  const headers = new Headers(request.headers);
  headers.set(POLICY_HEADER, policy);
  headers.set(NONCE_HEADER, nonce);
  // Tells the signed-in layout where to send the user back to if their session turns out to be
  // invalid. Overwrites anything the client sent; the layout still sanitizes it.
  headers.set(PATHNAME_HEADER, `${pathname}${search}`);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set(POLICY_HEADER, policy);
  return response;
}

export const config = {
  // Every page. API routes and static files run no scripts, so their policy has no nonce
  // (lib/security/headers.ts). Prefetches aren't left out, as Next's docs suggest: a browser can
  // keep a prefetched page and show it, and it would have no policy.
  matcher: ["/((?!api(?:/|$)|_next/static/).*)"],
};
