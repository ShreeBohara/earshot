import { canonicalJson, uuidv7 } from "@earshot/core";
import {
  type ConnectionInfo,
  type CrmAdapter,
  type CrmContext,
  CrmError,
  type CrmSchema,
  defaultMapping,
} from "@earshot/crm";
import { twentyAdapter } from "@earshot/crm/twenty";
import {
  ConnectionOwnerRequired,
  disconnectCrmConnection,
  listCrmConnections,
  saveCrmConnection,
} from "@earshot/db";
import {
  type AuditSigner,
  type CrmEnvironment,
  crmMasterKey,
  fetchBoundCrm,
  toHex,
  twentyOrigin,
} from "@earshot/keys/server";
import { isSteppedUp, stepUpEndsAt } from "../auth/fresh";
import type { withViewerTenant } from "../auth/viewer";
import type { Viewer } from "../auth/viewer-core";
import { isCrossSite, noStoreJson, readJsonBody } from "../keys/http";

const providers = { twenty: twentyAdapter() } satisfies Record<string, CrmAdapter>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function connectInput(
  value: unknown,
): value is { provider: "twenty"; apiBase: string; apiKey: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  return (
    Object.keys(data).length === 3 &&
    data.provider === "twenty" &&
    typeof data.apiBase === "string" &&
    data.apiBase.length <= 2048 &&
    typeof data.apiKey === "string" &&
    data.apiKey.length <= 8192 &&
    /^[A-Za-z0-9._~+/=-]+$/.test(data.apiKey)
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
  invalid_request: [400, "Check the connection details and try again."],
  origin_not_allowed: [400, "This Twenty origin is not enabled for this deployment."],
  invalid_credential: [401, "Twenty refused the supplied API key."],
  already_connected: [409, "This Twenty workspace is already connected."],
  not_found: [404, "This connection could not be found."],
  not_ready: [503, "CRM connections are unavailable on this deployment."],
  provider_unavailable: [503, "The connection could not be verified with Twenty."],
  server_error: [500, "The connection request could not be completed."],
} as const;
function fail(error: keyof typeof failures) {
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
        (s) => twentyOrigin(s.trim(), deps.env, deps.development) !== null,
      );
      return noStoreJson(200, {
        connections,
        canManage,
        ready: Boolean(master && signer && hasOrigin),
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
    if (request.method === "DELETE") {
      if (!id || !UUID.test(id)) return fail("not_found");
      const changed = await deps.withViewerTenant(
        (tx) => disconnectCrmConnection(tx, id, auth),
        viewer,
      );
      return changed ? noStoreJson(200, { disconnected: true }) : fail("not_found");
    }
    const master = await crmMasterKey(deps.env).catch(() => null);
    if (!master) return fail("not_ready");
    const payload = await readJsonBody(request, 16 * 1024);
    if (!connectInput(payload)) return fail("invalid_request");
    const { apiKey, provider } = payload;
    const apiBase = twentyOrigin(payload.apiBase, deps.env, deps.development);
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
      account = await adapter.verify(ctx);
      schema = await adapter.schema(ctx);
    } catch (e) {
      return fail(
        e instanceof CrmError && e.kind === "auth" ? "invalid_credential" : "provider_unavailable",
      );
    }
    if (!UUID.test(account.accountId) || JSON.stringify([account, schema]).includes(apiKey))
      return fail("provider_unavailable");
    const mapping = defaultMapping(schema, adapter.capabilities);
    const sha256 = toHex(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(mapping))),
      ),
    );
    const connection = await deps.withViewerTenant(
      (tx) =>
        saveCrmConnection(
          tx,
          {
            id: uuidv7(),
            status: "active",
            provider,
            accountId: account.accountId,
            apiBase,
            schema,
            mapping: { version: 1, sha256, mapping },
          },
          account.accountName?.slice(0, 255) || "Twenty workspace",
          apiKey,
          master,
          auth,
        ),
      viewer,
    );
    if (!connection) return fail("already_connected");
    deps.connected?.();
    return noStoreJson(201, { connection });
  } catch (e) {
    return fail(e instanceof ConnectionOwnerRequired ? "forbidden" : "server_error");
  }
}
