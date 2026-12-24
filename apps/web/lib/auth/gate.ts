// The first stop for every request to /api/auth. What can't work is answered here, without the
// database (docs/adr/0078): a hosted copy's database sleeps when nobody uses it, and being awake is
// what its free plan counts, so somebody who only keeps trying must not wake it.
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getIP } from "better-auth/api";
import type { Logger } from "../log";

/** Cloudflare's rate limiter, bound as SIGN_IN_LIMITER in wrangler.jsonc. */
export type AttemptLimiter = {
  limit(options: { key: string }): Promise<{ success: boolean }>;
};

/** Its period in wrangler.jsonc, where 60 seconds is the longest it allows. */
export const LIMITER_PERIOD_SECONDS = 60;

/**
 * The endpoints Earshot's pages call, by the names Better Auth gives them. It serves many more, for
 * passwords, linked accounts and changes of address, and some ask the database about anybody's
 * token. Those answer 404. Earshot's own server code may still call any of them.
 */
const ENDPOINTS: ReadonlySet<string> = new Set([
  "/sign-in/social",
  "/callback/:id",
  "/sign-in/magic-link",
  "/magic-link/verify",
  "/passkey/generate-authenticate-options",
  "/passkey/verify-authentication",
  "/passkey/generate-register-options",
  "/passkey/verify-registration",
  "/passkey/delete-passkey",
  "/get-session",
  "/delete-user",
]);

/** What a request for an email link gets on a server that can't send one. */
export const emailUnavailable = () =>
  new APIError("SERVICE_UNAVAILABLE", {
    code: "EMAIL_UNAVAILABLE",
    message: "Email sign-in isn't available on this server. Sign in another way.",
  });

export function gate({
  baseURL,
  limiter,
  emailLinks,
  log,
}: {
  baseURL: string;
  /** Counts each visitor's requests to each endpoint. Without it, Better Auth counts in Postgres. */
  limiter: AttemptLimiter | undefined;
  /** Whether this server can send sign-in links. */
  emailLinks: boolean;
  log: Logger;
}) {
  // Deployments of one Cloudflare account share the limiter's counters.
  const { host } = new URL(baseURL);

  async function allowed(visitor: string, endpoint: string): Promise<boolean> {
    if (!limiter) return true;
    try {
      return (await limiter.limit({ key: `${host}|${visitor}|${endpoint}` })).success;
    } catch (error) {
      // Nobody should be locked out because the counting broke.
      log.error("the sign-in limiter failed, so this request wasn't counted", { error });
      return true;
    }
  }

  return {
    id: "gate",
    hooks: {
      before: [
        {
          // Calls from Earshot's own server code have no request.
          matcher: (context) => Boolean(context.request),
          handler: createAuthMiddleware(async (context) => {
            const { path: endpoint, request } = context;
            if (!request) return;
            if (!ENDPOINTS.has(endpoint)) throw new APIError("NOT_FOUND");
            const visitor = getIP(request, context.context.options) ?? "unknown";
            if (!(await allowed(visitor, endpoint))) {
              throw new APIError(
                "TOO_MANY_REQUESTS",
                { message: "Too many requests. Please try again later." },
                { "x-retry-after": String(LIMITER_PERIOD_SECONDS) },
              );
            }
            if (emailLinks) return;
            if (endpoint === "/sign-in/magic-link") {
              log.warn("no sign-in link sent: RESEND_API_KEY and EMAIL_FROM are not set");
              throw emailUnavailable();
            }
            if (endpoint === "/magic-link/verify") {
              throw context.redirect(`${baseURL}/sign-in?error=INVALID_TOKEN`);
            }
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
