import { canonicalJson, uuidv7 } from "@earshot/core";
import {
  type ConnectionInfo,
  type CrmContext,
  CrmError,
  type CrmSchema,
  defaultMapping,
} from "@earshot/crm";
import { externalAdapters as providers } from "@earshot/crm/providers";
import {
  ConnectionOwnerRequired,
  disconnectCrmConnection,
  listCrmConnections,
  priorUserGrant,
  rotateCrmConnection,
  saveCrmConnection,
} from "@earshot/db";
import {
  type AuditSigner,
  approvedCrmOrigin,
  type CrmEnvironment,
  crmMasterKey,
  fetchBoundCrm,
  revokeGrant,
  toHex,
  userOAuth,
} from "@earshot/keys/server";
import { isSteppedUp, stepUpEndsAt } from "../auth/fresh";
import type { withViewerTenant } from "../auth/viewer";
import type { Viewer } from "../auth/viewer-core";
import { isCrossSite, noStoreJson, readJsonBody } from "../keys/http";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function connectInput(value: unknown): value is {
  provider: keyof typeof providers;
  apiBase: string;
  apiKey: string;
  revision?: number;
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const d = value as Record<string, unknown>;
  return (
    Object.keys(d).every((k) => ["provider", "apiBase", "apiKey", "revision"].includes(k)) &&
    (d.provider === "twenty" || d.provider === "hubspot" || d.provider === "attio") &&
    typeof d.apiBase === "string" &&
    d.apiBase.length <= 2048 &&
    typeof d.apiKey === "string" &&
    d.apiKey.length <= 8192 &&
    /^[A-Za-z0-9._~+/=-]+$/.test(d.apiKey) &&
    (d.revision === undefined || Number.isSafeInteger(d.revision))
  );
}
export interface CrmConnectionDeps {
  readonly connected?: () => void;
  readonly withViewerTenant: typeof withViewerTenant;
  readonly env: CrmEnvironment;
  readonly development: boolean;
  readonly signer: () => Promise<AuditSigner | null>;
  readonly now: () => Date;
  readonly fetch: (request: Request) => Promise<Response>;
}
const failures = {
  forbidden: [403, "Manage CRM connections from your workspace settings."],
  step_up_required: [403, "Confirm your sign-in and try again."],
  missing_permissions: [403, "The credential lacks required workspace permissions."],
  invalid_request: [400, "Check the connection details and try again."],
  origin_not_allowed: [400, "This CRM origin is not enabled for this deployment."],
  invalid_credential: [401, "The CRM refused this credential."],
  already_connected: [409, "This account is already connected or its configuration changed."],
  not_found: [404, "This connection could not be found."],
  not_ready: [503, "CRM connections are unavailable on this deployment."],
  provider_unavailable: [503, "The connection could not be verified with the CRM."],
  server_error: [500, "The connection request could not be completed."],
} as const;
export function fail(error: keyof typeof failures) {
  const [status, message] = failures[error];
  return noStoreJson(status, { error, message });
}
export async function crmConnectionsRoute(
  viewer: Viewer,
  request: Request,
  deps: CrmConnectionDeps,
  id?: string,
) {
  try {
    const canManage = viewer.role === "owner";
    const steppedUp = isSteppedUp(viewer.session, deps.now());
    if (request.method === "GET") {
      const [connections, master, signer] = await Promise.all([
        deps.withViewerTenant(listCrmConnections, viewer),
        crmMasterKey(deps.env).catch(() => null),
        deps.signer(),
      ]);
      const hasOrigin = deps.env.EARSHOT_TWENTY_ORIGINS?.split(",").some(
        (s) => approvedCrmOrigin("twenty", s.trim(), deps.env, deps.development) !== null,
      );
      return noStoreJson(200, {
        connections,
        canManage,
        ready: Boolean(master && signer),
        providers: {
          twenty: Boolean(hasOrigin),
          hubspot: true,
          attio: true,
          oauth: Boolean(userOAuth(deps.env)),
        },
        steppedUp,
        stepUpEndsAt: stepUpEndsAt(viewer.session).toISOString(),
      });
    }
    if (
      !canManage ||
      isCrossSite(request) ||
      request.headers.get("origin") !== new URL(request.url).origin
    )
      return fail("forbidden");
    if (!steppedUp) return fail("step_up_required");
    const signer = await deps.signer();
    if (!signer) return fail("not_ready");
    const auth = {
      signer,
      method: viewer.session.signInMethod,
      signedInAt: viewer.session.createdAt.toISOString(),
    };
    const master = await crmMasterKey(deps.env).catch(() => null);
    if (request.method === "DELETE") {
      if (!id || !UUID.test(id)) return fail("not_found");
      const detached = await deps.withViewerTenant(async (tx) => {
        const prior = await priorUserGrant(tx, id, master);
        const removed = await disconnectCrmConnection(tx, id, auth);
        return { prior, removed };
      }, viewer);
      if (!detached.removed) return fail("not_found");
      return noStoreJson(200, {
        disconnected: true,
        ...(detached.prior ? { providerRevoked: await retire(detached.prior.refresh, deps) } : {}),
      });
    }
    if (!master) return fail("not_ready");
    const payload = await readJsonBody(request, 16 * 1024);
    if (!connectInput(payload)) return fail("invalid_request");
    const { apiKey, provider } = payload;
    if (
      (request.method === "PUT") !== Boolean(id) ||
      (id && (!UUID.test(id) || payload.revision === undefined)) ||
      (!id && payload.revision !== undefined)
    )
      return fail("invalid_request");
    const apiBase = approvedCrmOrigin(provider, payload.apiBase, deps.env, deps.development);
    if (!apiBase) return fail("origin_not_allowed");
    const adapter = providers[provider];
    const ctx: CrmContext = {
      connection: { id: null, accountId: "", apiBase },
      async fetch(request) {
        return fetchBoundCrm(
          request,
          apiBase,
          { header: "authorization", value: `Bearer ${apiKey}` },
          deps.fetch,
        );
      },
    };
    let account: ConnectionInfo;
    let schema: CrmSchema;
    try {
      if (provider === "attio") {
        const response = await ctx.fetch(new Request(`${apiBase}/v2/self`), { kind: "read" });
        if (!response.ok)
          return fail(response.status === 401 ? "invalid_credential" : "provider_unavailable");
        const info = (await response.json()) as {
          active?: boolean;
          token_level?: string;
          scope?: string;
        };
        if (!info.active) return fail("invalid_credential");
        const scopes = new Set(info.scope?.split(/\s+/));
        if (
          info.token_level !== "workspace" ||
          ![
            "record_permission:read-write",
            "object_configuration:read",
            "user_management:read",
            "note:read-write",
            "task:read-write",
          ].every((s) => scopes.has(s) || (s.endsWith(":read") && scopes.has(`${s}-write`)))
        )
          return fail("missing_permissions");
      }
      account = await adapter.verify(ctx);
      schema = await adapter.schema({
        ...ctx,
        connection: { id: null, apiBase, accountId: account.accountId },
      });
    } catch (e) {
      return fail(
        e instanceof CrmError && e.kind === "auth"
          ? "invalid_credential"
          : e instanceof CrmError && e.kind === "forbidden"
            ? "missing_permissions"
            : "provider_unavailable",
      );
    }
    if (
      !(provider === "hubspot"
        ? /^[1-9]\d{0,19}$/.test(account.accountId)
        : UUID.test(account.accountId)) ||
      JSON.stringify([account, schema]).includes(apiKey)
    )
      return fail("provider_unavailable");
    const mapping = defaultMapping(schema, adapter.capabilities, {
      reps: [{ userId: viewer.user.id, email: viewer.user.email }],
    });
    const sha256 = toHex(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(mapping))),
      ),
    );
    const binding = {
      id: id ?? uuidv7(),
      status: "active",
      provider,
      accountId: account.accountId,
      apiBase,
      schema,
      mapping: { version: 1, sha256, mapping },
    };
    const { connection, prior } = await deps.withViewerTenant(async (tx) => {
      const prior = id ? await priorUserGrant(tx, id, master) : null;
      const connection = id
        ? await rotateCrmConnection(tx, binding, payload.revision ?? 0, apiKey, master, auth)
        : await saveCrmConnection(
            tx,
            binding,
            account.accountName?.slice(0, 255) ||
              {
                twenty: "Twenty workspace",
                hubspot: `HubSpot account ${account.accountId}`,
                attio: "Attio workspace",
              }[provider],
            apiKey,
            master,
            auth,
          );
      return { connection, prior };
    }, viewer);
    if (!connection) return fail("already_connected");
    deps.connected?.();
    return noStoreJson(id ? 200 : 201, {
      connection,
      ...(prior ? { providerRevoked: await retire(prior.refresh, deps) } : {}),
    });
  } catch (e) {
    return fail(e instanceof ConnectionOwnerRequired ? "forbidden" : "server_error");
  }
}

export async function retire(refresh: string | null, deps: CrmConnectionDeps) {
  const config = userOAuth(deps.env);
  if (!config || !refresh) return false;
  return revokeGrant(config, refresh, deps.fetch).then(
    () => true,
    () => false,
  );
}
