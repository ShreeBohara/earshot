// Where the browser opens the session socket: the edge Worker's origin, from the Worker's
// environment. Apart from ./config.ts because proxy.ts reads it for every page's Content Security
// Policy (../security/policy.ts), and shouldn't load what signing tickets needs.
import { isLoopback, type Mode } from "../auth/mode";

export type EdgeEnv = {
  EDGE_PUBLIC_URL?: string | undefined;
  EDGE_DEV_URL?: string | undefined;
};

/**
 * The session routes can't run safely with this environment. The message names the variable and
 * the fix, and never quotes a value, so it is safe to log.
 */
export class SessionConfigError extends Error {
  override name = "SessionConfigError";
}

/** Where `wrangler dev` serves the edge Worker, as app/api/health/route.ts assumes too. */
const DEV_EDGE_URL = "http://localhost:8787";

/**
 * The edge Worker's origin as a WebSocket origin.
 *
 * `EDGE_PUBLIC_URL` is its public origin, with no path. Required outside development, where it must
 * use https (or wss) unless it's localhost. `next dev` falls back to `EDGE_DEV_URL`, then to
 * `http://localhost:8787`.
 */
export function readEdgeOrigin(env: EdgeEnv, mode: Mode): string {
  const publicUrl = env.EDGE_PUBLIC_URL?.trim();
  if (publicUrl) return parseEdgeOrigin(publicUrl, "EDGE_PUBLIC_URL", mode);
  if (mode === "production") {
    throw new SessionConfigError(
      "EDGE_PUBLIC_URL is not set. It is required outside development: set it to the edge Worker's public origin.",
    );
  }
  return parseEdgeOrigin(env.EDGE_DEV_URL?.trim() || DEV_EDGE_URL, "EDGE_DEV_URL", mode);
}

/**
 * An http(s) or ws(s) origin as a WebSocket origin. Browsers open `ws:` and `wss:` URLs on every
 * version Earshot supports, so the route hands the client one it can use as is.
 */
function parseEdgeOrigin(raw: string, name: string, mode: Mode): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SessionConfigError(
      `${name} must be an absolute URL, such as https://earshot-edge.example.workers.dev`,
    );
  }
  const secure = url.protocol === "https:" || url.protocol === "wss:";
  if (!secure && url.protocol !== "http:" && url.protocol !== "ws:") {
    throw new SessionConfigError(`${name} must use https`);
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new SessionConfigError(`${name} must be an origin, with no path, query, or credentials`);
  }
  if (mode === "production" && !secure && !isLoopback(url.hostname)) {
    throw new SessionConfigError(`${name} must use https outside development (or be localhost)`);
  }
  return `${secure ? "wss" : "ws"}://${url.host}`;
}
