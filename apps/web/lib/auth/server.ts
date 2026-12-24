// The Better Auth server, as a factory with every dependency passed in: the app builds one per
// isolate (lib/auth/index.ts) and tests build their own against PGlite. No Next or Cloudflare
// imports here beyond Better Auth's own Next cookie plugin, which no-ops outside a request.
import { passkey } from "@better-auth/passkey";
import {
  deleteSoleMemberWorkspaces,
  ensureWorkspace,
  schema,
  soleMemberWorkspaceSessionIds,
} from "@earshot/db";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { nextCookies } from "better-auth/next-js";
import { magicLink } from "better-auth/plugins/magic-link";
import type { AppDb } from "../db/types";
import type { Logger } from "../log";
import { betterAuthLog } from "./better-auth-log";
import type { AuthConfig } from "./config";
import { COOKIE_PREFIX } from "./cookies";
import { createMagicLinkSender, EmailDeliveryError, type SendMagicLink } from "./email";
import { FRESH_SESSION_SECONDS } from "./fresh";
import { type AttemptLimiter, emailUnavailable, gate } from "./gate";
import { NOT_INVITED, signUpRefusal, UNVERIFIED_EMAIL } from "./invites";
import { signInMethodFor } from "./sign-in-method";
import { allowMagicLinkFor } from "./throttle";

/** Magic links work once and expire after five minutes (Better Auth's default). */
export const MAGIC_LINK_TTL_SECONDS = 5 * 60;

// How recent a sign-in must be for sensitive actions (lib/auth/fresh.ts).
export { FRESH_SESSION_SECONDS };

/**
 * Per address, whatever the client IP: at most this many magic links per sliding window. The window
 * matches the longest rule below, because Better Auth prunes `rate_limit` rows older than that.
 */
export const MAGIC_LINKS_PER_ADDRESS = { max: 5, windowMs: 10 * 60 * 1000 };

/**
 * Per client IP and path, stored in Postgres so every Worker isolate shares the counters
 * (rate_limit, migration 0011). Paths are relative to /api/auth. With Cloudflare's limiter bound,
 * the gate does this counting instead (./gate.ts, docs/adr/0078).
 */
export const RATE_LIMIT_RULES = {
  // Read-only and frequent; limiting it would cost a database round trip per call for nothing.
  "/get-session": false,
  "/sign-in/magic-link": { window: 600, max: 5 },
  "/magic-link/verify": { window: 60, max: 10 },
  "/sign-in/social": { window: 60, max: 10 },
  "/callback/*": { window: 60, max: 20 },
  "/passkey/generate-authenticate-options": { window: 60, max: 20 },
  "/passkey/verify-authentication": { window: 60, max: 10 },
  "/delete-user": { window: 600, max: 5 },
} as const;

/** Said to an API client. A browser gets the sign-in page's own words for each code. */
const SIGN_UP_REFUSALS = {
  [NOT_INVITED]: "This Earshot is invite-only, and that email address isn't invited.",
  [UNVERIFIED_EMAIL]: "The provider hasn't confirmed that this email address is yours.",
} as const;

/**
 * Deletes the Durable Object storage of these capture sessions (the edge Worker's RPC
 * `purgeSessions`, lib/auth/edge.ts). Resolves once every session is purged; throws otherwise.
 */
export type PurgeSessions = (sessionIds: readonly string[]) => Promise<void>;

export type AuthDeps = {
  config: AuthConfig;
  /** The owner connection. In the app it resolves to the current request's pool on every use. */
  db: AppDb;
  log: Logger;
  /** Purges deleted sessions' Durable Object storage before an account's rows go. */
  purgeSessions: PurgeSessions;
  /** Replaces the sender built from `config` (tests). */
  sendMagicLink?: SendMagicLink;
  /** For Resend (tests replace it). */
  fetch?: typeof fetch;
  /** Overrides the default: on in production, off in development. */
  rateLimit?: boolean;
  /** Cloudflare's rate limiter, where the Worker has one. */
  limiter?: AttemptLimiter | undefined;
};

export function createAuth({
  config,
  db,
  log,
  purgeSessions,
  sendMagicLink,
  fetch,
  rateLimit,
  limiter,
}: AuthDeps) {
  const limited = rateLimit ?? config.mode === "production";
  const send =
    sendMagicLink ??
    createMagicLinkSender({
      mode: config.mode,
      email: config.email,
      ttlMinutes: MAGIC_LINK_TTL_SECONDS / 60,
      ...(fetch ? { fetch } : {}),
    });

  // Said once per isolate, with counts and never an address.
  const { signUp } = config;
  if (signUp.kind === "invited" && signUp.ignored > 0) {
    log.warn("EARSHOT_INVITED_EMAILS has entries that aren't email addresses; they're ignored", {
      ignored: signUp.ignored,
      invited: signUp.emails.size,
    });
  }

  return betterAuth({
    appName: "Earshot",
    baseURL: config.baseURL,
    secret: config.secret,
    trustedOrigins: config.trustedOrigins,
    // Text ids and table shapes from packages/db/src/schema/auth.ts. `transaction: true` makes
    // multi-step writes atomic (an OAuth user and their account; consuming a magic link), which is
    // why Better Auth runs on the WebSocket pool and not neon-http (docs/adr/0018).
    database: drizzleAdapter(db, { provider: "pg", schema, transaction: true }),
    emailAndPassword: { enabled: false },
    socialProviders: {
      ...(config.social.github ? { github: config.social.github } : {}),
      ...(config.social.google ? { google: config.social.google } : {}),
    },
    session: {
      freshAge: FRESH_SESSION_SECONDS,
      additionalFields: {
        // How this sign-in happened (migration 0013, docs/adr/0033). Set by the hook below when the
        // session is created, never from a request (input: false), and returned with the session.
        signInMethod: { type: "string", required: false, input: false, defaultValue: "unknown" },
      },
    },
    user: {
      deleteUser: {
        enabled: true,
        // Delete the workspaces only this user belongs to first (cascading their tenant data);
        // deleting the user then cascades their sessions, accounts, passkeys, and memberships.
        beforeDelete: async (user) => {
          // A session's Durable Object keeps its own copy of the log until Postgres confirms it,
          // and a deleted session never can be: purge that storage first. If the purge fails,
          // stop before anything is deleted, so the user can simply try again.
          const sessionIds = await soleMemberWorkspaceSessionIds(db, user.id);
          try {
            await purgeSessions(sessionIds);
          } catch (error) {
            log.error("account deletion stopped: purging session storage failed", { error });
            throw new APIError("SERVICE_UNAVAILABLE", {
              code: "PURGE_FAILED",
              message:
                "We couldn't finish deleting your session data. Nothing was deleted; try again in a minute.",
            });
          }
          await deleteSoleMemberWorkspaces(db, user.id);
        },
      },
    },
    databaseHooks: {
      session: {
        create: {
          // Runs inside the endpoint that is signing the user in, so its route says how: a magic
          // link, a passkey, or an OAuth callback (lib/auth/sign-in-method.ts).
          before: async (_session, context) => ({
            data: { signInMethod: signInMethodFor(context) },
          }),
        },
      },
      user: {
        create: {
          // Every way to get an account ends here, whatever the sign-in method: Better Auth writes
          // no user row without running this first (docs/adr/0072). Throwing stops the sign-up
          // before anything is stored, and the browser returns to the sign-in page with the code.
          before: async (user) => {
            const refusal = signUpRefusal(signUp, user);
            if (!refusal) return;
            const nobody = signUp.kind === "invited" && signUp.emails.size === 0;
            log.warn(
              nobody
                ? "sign-up refused: EARSHOT_INVITED_EMAILS names nobody, so nobody new can join"
                : "sign-up refused",
              { reason: refusal },
            );
            throw new APIError("FORBIDDEN", {
              code: refusal,
              message: SIGN_UP_REFUSALS[refusal],
            });
          },
          // Runs after the user row commits. If it fails, sign-in still succeeds and the next
          // request repairs it: getViewer calls ensureWorkspace when a user has no workspace.
          after: async (user) => {
            try {
              await ensureWorkspace(db, user);
            } catch (error) {
              log.error("workspace bootstrap failed at sign-up; the next request retries it", {
                userId: user.id,
                error,
              });
            }
          },
        },
      },
    },
    // Where a failed sign-in goes when the request that began it named no page. Better Auth's own
    // error page is off-brand and quotes its codes.
    onAPIError: { errorURL: `${config.baseURL}/sign-in` },
    account: {
      // Starting a GitHub or Google sign-in keeps its state in an encrypted cookie, so it needs no
      // database. Only somebody the provider vouches for gets that far (docs/adr/0078).
      storeStateStrategy: "cookie",
    },
    rateLimit: {
      enabled: limited,
      storage: "database",
      window: 60,
      max: 100,
      customRules: limiter
        ? {
            // Longer than Cloudflare's limiter can count. A link is stored in the database anyway.
            ...(send ? { "/sign-in/magic-link": RATE_LIMIT_RULES["/sign-in/magic-link"] } : {}),
            "/**": false,
          }
        : { ...RATE_LIMIT_RULES },
    },
    advanced: {
      cookiePrefix: COOKIE_PREFIX,
      useSecureCookies: config.baseURL.startsWith("https:"),
      // Set by Cloudflare's edge and not forgeable by the client, unlike X-Forwarded-For.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
    telemetry: { enabled: false },
    // Level and scrubbed message only; of any arguments, just an Error's name and code.
    logger: { level: "warn", log: betterAuthLog(log) },
    plugins: [
      gate({
        baseURL: config.baseURL,
        limiter: limited ? limiter : undefined,
        emailLinks: Boolean(send),
        log,
      }),
      magicLink({
        expiresIn: MAGIC_LINK_TTL_SECONDS,
        // Only a hash of each token is stored, so a database leak reveals no working links.
        storeToken: "hashed",
        sendMagicLink: async ({ email, url }) => {
          if (!send) throw emailUnavailable();
          const allowed =
            !limited ||
            (await allowMagicLinkFor(db, email, {
              ...MAGIC_LINKS_PER_ADDRESS,
              secret: config.secret,
            }));
          if (!allowed) {
            // Answer as if it was sent, so the response doesn't reveal the address's history.
            log.warn("magic link not sent: too many requests for one address");
            return;
          }
          try {
            await send({ email, url });
          } catch (error) {
            if (error instanceof EmailDeliveryError) {
              // The message is ours: it carries the provider's HTTP status and nothing else.
              log.error(`magic link not sent: ${error.message}`);
              throw new APIError("BAD_GATEWAY", {
                code: "EMAIL_NOT_SENT",
                message: "We couldn't send the email. Try again in a minute.",
              });
            }
            throw error;
          }
        },
      }),
      passkey({
        rpID: new URL(config.baseURL).hostname,
        rpName: "Earshot",
        origin: config.baseURL,
      }),
      // Lets server actions set Better Auth's cookies. Must stay last.
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
