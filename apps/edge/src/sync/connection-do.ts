// ConnectionDO (Phase 6 spec §4.6, decisions 12 and 14; docs/adr/0040): one Durable Object per CRM
// connection (`idFromName(connectionId)`), so every call to one CRM account shares one budget, and
// the credential lives here, never in a Workflow's params, a step's result, an event, a Queue
// message, or a log.
//
// Its RPC `fetchCrm(request, call)` (the spec's `fetch(request, cost)`, renamed: a stub's `fetch`
// is the object's HTTP handler, which takes no second argument):
// - refuses at once while the connection needs reauthorizing (a 401 that sends nothing);
// - waits for a token from the provider's buckets (`Limiter`, `@earshot/crm`);
// - adds the credential from a `CredentialSource` (WP5 unseals static keys; WP6 adds HubSpot's
//   refresh), and refuses without one;
// - on a 429, pauses every call until its `Retry-After` (HubSpot sends none: 10 s);
// - on a 401, marks the connection `needs_reauth`;
// - keeps its health: the last success, the last error's kind, `needs_reauth`, and any pause.
//
// The demo CRM and tests don't come here: the demo CRM never leaves Postgres. The mirror's polling
// alarm (WP7) and HubSpot's refresh (WP6) join this object later.
import { DurableObject } from "cloudflare:workers";
import type { CrmProvider, SyncErrorKind } from "@earshot/core";
import { type CallCost, Limiter, PROVIDER_LIMITS, retryAfterMs, twentyLimits } from "@earshot/crm";
import { fetchBoundCrm, userGrantPermits } from "@earshot/keys/server";
import { createLogger } from "../log";
import { databaseCredentials } from "./credentials";

/** A CRM a connection reaches: any but the demo CRM. */
export type ConnectionProvider = Exclude<CrmProvider, "demo">;

/** One call through a connection: how it counts, the CRM, and the connection. */
export interface ConnectionCall {
  readonly kind: CallCost["kind"];
  readonly configuredAt?: string | undefined;
  readonly privateGrant?: { ownerId: string; actorId: string } | undefined;
  readonly provider: ConnectionProvider;
  readonly connectionId: string;
  readonly workspaceId?: string | undefined;
  readonly accountId?: string;
  readonly apiBase?: string;
}

/** A header that authorizes a call, such as `authorization: Bearer …`. */
export interface Credential {
  readonly revision?: number;
  readonly header: string;
  readonly value: string;
}

/**
 * Where a connection's credential comes from (WP5 unseals a static key with
 * `EARSHOT_CRM_MASTER_KEY`; WP6 refreshes HubSpot's OAuth token, one refresh at a time). Null when
 * there's none: the connection isn't usable.
 */
export interface CredentialSource {
  readonly authoritative?: boolean;
  authorize(
    call: ConnectionCall,
    requestOrigin: string,
  ): Promise<Credential | null | "invalid_binding">;
  refused?(call: ConnectionCall, requestOrigin: string, revision?: number): Promise<void>;
}

/** A connection's health, for Settings → CRM (WP5). */
export interface ConnectionHealth {
  readonly lastSuccessAt: string | null;
  readonly lastErrorAt: string | null;
  readonly lastErrorKind: SyncErrorKind | null;
  readonly needsReauth: boolean;
  readonly pausedUntil: string | null;
}

const NO_HEALTH: ConnectionHealth = {
  lastSuccessAt: null,
  lastErrorAt: null,
  lastErrorKind: null,
  needsReauth: false,
  pausedUntil: null,
};

export interface ConnectionDeps {
  readonly credentials: CredentialSource;
  /** How calls leave: the global `fetch` in production, a CRM in memory in tests. */
  readonly fetch: (request: Request) => Promise<Response>;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** An answer this object makes itself, without calling the CRM. */
function refusal(code: string): Response {
  return new Response(JSON.stringify({ error: { code } }), {
    status: 401,
    headers: { "content-type": "application/json" },
  });
}

/** The connection's object: see the top of this file. */
export class ConnectionRuntime extends DurableObject<Env> {
  readonly #deps: ConnectionDeps;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  #limiter: Limiter | null = null;
  #limiterFor: string | null = null;

  constructor(ctx: DurableObjectState, env: Env, deps: ConnectionDeps) {
    super(ctx, env);
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    this.#sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async #health(): Promise<ConnectionHealth> {
    return (await this.ctx.storage.get<ConnectionHealth>("health")) ?? NO_HEALTH;
  }

  async #setHealth(change: Partial<ConnectionHealth>): Promise<void> {
    await this.ctx.storage.put("health", { ...(await this.#health()), ...change });
  }

  async #limits(provider: ConnectionProvider, pausedUntil: string | null): Promise<Limiter> {
    const perMinute = (await this.ctx.storage.get<number>("perMinute")) ?? null;
    const key = `${provider}:${perMinute ?? ""}`;
    if (this.#limiter === null || this.#limiterFor !== key) {
      const spec =
        provider === "twenty" && perMinute !== null
          ? twentyLimits(perMinute)
          : PROVIDER_LIMITS[provider];
      const limiter = new Limiter(spec);
      if (pausedUntil) limiter.pause(Date.parse(pausedUntil));
      this.#limiter = limiter;
      this.#limiterFor = key;
    }
    return this.#limiter;
  }

  /** One call to the CRM, limited, authorized, and watched: see the top of this file. */
  async fetchCrm(request: Request, call: ConnectionCall): Promise<Response> {
    const url = new URL(request.url);
    if (
      !this.ctx.id.equals(this.env.CONNECTION.idFromName(call.connectionId)) ||
      url.username ||
      url.password ||
      (call.apiBase !== undefined && url.origin !== call.apiBase)
    )
      return refusal("invalid_destination");
    if (call.privateGrant && !userGrantPermits(request, call.kind))
      return new Response(null, { status: 403 });
    const health = await this.#health();
    if (!this.#deps.credentials.authoritative && health.needsReauth) return refusal("needs_reauth");
    const limiter = await this.#limits(call.provider, health.pausedUntil);
    await limiter.waitForTurn(call.kind, this.#now, this.#sleep);
    const credential = await this.#deps.credentials.authorize(call, url.origin);
    if (credential === "invalid_binding") return refusal("invalid_destination");
    if (credential === null) {
      await this.#setHealth({
        lastErrorAt: new Date(this.#now()).toISOString(),
        lastErrorKind: "auth",
        needsReauth: true,
      });
      return refusal("no_credential");
    }
    let response: Response;
    try {
      response = await fetchBoundCrm(
        request,
        call.apiBase ?? url.origin,
        credential,
        this.#deps.fetch,
      );
    } catch {
      await this.#setHealth({
        lastErrorAt: new Date(this.#now()).toISOString(),
        lastErrorKind: "transient",
      });
      // Fixed words: a runtime's network error can name the URL.
      throw new TypeError("network error: the CRM didn't answer");
    }
    const at = new Date(this.#now()).toISOString();
    if (response.status === 429) {
      const pause = limiter.pauseFor(retryAfterMs(response.headers, this.#now()));
      limiter.pause(this.#now() + pause);
      await this.#setHealth({
        lastErrorAt: at,
        lastErrorKind: "rate_limited",
        pausedUntil: new Date(limiter.pausedUntil).toISOString(),
      });
      createLogger().warn("crm rate limited", { provider: call.provider, pauseMs: pause });
    } else if (response.status === 401) {
      await this.#deps.credentials.refused?.(call, url.origin, credential.revision);
      await this.#setHealth({ lastErrorAt: at, lastErrorKind: "auth", needsReauth: true });
      createLogger().warn("crm refused the credential", { provider: call.provider });
    } else if (response.status >= 500) {
      await this.#setHealth({ lastErrorAt: at, lastErrorKind: "transient" });
    } else if (response.ok) {
      await this.#setHealth({ needsReauth: false, lastSuccessAt: at });
    }
    return response;
  }

  /** The connection's health, for Settings → CRM. */
  async health(): Promise<ConnectionHealth> {
    return this.#health();
  }

  /** A fixed credential (WP5 reconnects, WP6 refreshes): the connection takes calls again. */
  async reauthorized(): Promise<void> {
    await this.#setHealth({ needsReauth: false });
  }

  /**
   * A self-hosted Twenty's own rate, in calls a minute (80 by default; null puts the default back).
   * A rate that isn't a whole number from 1 to 10,000 is answered, not thrown.
   */
  async configure(settings: {
    readonly perMinute: number | null;
  }): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: "invalid_rate" }> {
    if (settings.perMinute === null) {
      await this.ctx.storage.delete("perMinute");
      return { ok: true };
    }
    try {
      twentyLimits(settings.perMinute);
    } catch {
      return { ok: false, reason: "invalid_rate" };
    }
    await this.ctx.storage.put("perMinute", settings.perMinute);
    return { ok: true };
  }
}

/** The production object: credentials from the active tenant-bound row, calls to its verified origin. */
export class ConnectionDO extends ConnectionRuntime {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, { credentials: databaseCredentials(env), fetch: (request) => fetch(request) });
  }
}
