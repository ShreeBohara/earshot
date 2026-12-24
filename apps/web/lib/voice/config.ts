// Session configuration from the Worker's environment (env.d.ts): the secret that signs session
// tickets, and where the browser opens the session socket. Pure: no Cloudflare or Next imports,
// so tests pass whatever environment they need. Like lib/auth/config.ts, development has a
// default for everything, and anywhere else a missing or unsafe value fails closed.
import {
  DEV_SESSION_TICKET_SECRET,
  isDevTicketSecret,
  MIN_TICKET_SECRET_BYTES,
} from "@earshot/core";
import { MODE, type Mode } from "../auth/mode";
import { type EdgeEnv, readEdgeOrigin, SessionConfigError } from "./edge-origin";

export { SessionConfigError } from "./edge-origin";

/** The environment variables the session routes read. All optional: `next dev` runs with none. */
export type SessionEnv = EdgeEnv & {
  EARSHOT_SESSION_TICKET_SECRET?: string | undefined;
};

export type SessionConfig = {
  /** Signs tickets. The edge Worker verifies them with the same value. */
  ticketSecret: string;
  /** The edge Worker's origin as a WebSocket origin: `wss://…`, or `ws://` for localhost only. */
  edgeOrigin: string;
};

function value(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Reads and checks the session environment.
 *
 * - `EARSHOT_SESSION_TICKET_SECRET`: at least 32 bytes. Required outside development, where the
 *   development-only secret from `@earshot/core` is refused (`isDevTicketSecret`), as Better
 *   Auth's development secret is. `next dev` falls back to it, and so does the edge Worker, so a
 *   fresh clone signs and verifies tickets with no `.dev.vars`. Surrounding whitespace is
 *   trimmed; the edge Worker must trim the same way, or signatures won't match.
 * - The edge Worker's address: `readEdgeOrigin` (./edge-origin.ts).
 */
export function readSessionConfig(env: SessionEnv, mode: Mode = MODE): SessionConfig {
  const rawSecret = value(env.EARSHOT_SESSION_TICKET_SECRET);
  if (mode === "production" && !rawSecret) {
    throw new SessionConfigError(
      "EARSHOT_SESSION_TICKET_SECRET is not set. It is required outside development: set the same secret on both Workers (openssl rand -base64 32).",
    );
  }
  const ticketSecret = rawSecret ?? DEV_SESSION_TICKET_SECRET;
  if (mode === "production" && isDevTicketSecret(ticketSecret)) {
    throw new SessionConfigError(
      "EARSHOT_SESSION_TICKET_SECRET is the development-only value; generate a new one (openssl rand -base64 32).",
    );
  }
  if (new TextEncoder().encode(ticketSecret).byteLength < MIN_TICKET_SECRET_BYTES) {
    throw new SessionConfigError(
      `EARSHOT_SESSION_TICKET_SECRET must be at least ${MIN_TICKET_SECRET_BYTES} bytes (openssl rand -base64 32).`,
    );
  }

  return { ticketSecret, edgeOrigin: readEdgeOrigin(env, mode) };
}
