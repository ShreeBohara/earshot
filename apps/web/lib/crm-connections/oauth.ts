import { activateCrmOAuth, consumeCrmOAuth, priorUserGrant, startCrmOAuth } from "@earshot/db";
import {
  authorizationUrl,
  CALLBACK,
  crmMasterKey,
  exchangeGrant,
  revokeGrant,
  toHex,
  userOAuth,
} from "@earshot/keys/server";
import { isSteppedUp } from "../auth/fresh";
import type { Viewer } from "../auth/viewer-core";
import { isCrossSite, noStoreJson, readJsonBody } from "../keys/http";
import { type CrmConnectionDeps, fail, retire, UUID } from "./routes";

async function digest(state: string) {
  return toHex(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(state))),
  );
}
export async function beginGrant(viewer: Viewer, request: Request, deps: CrmConnectionDeps) {
  try {
    if (
      viewer.role !== "owner" ||
      isCrossSite(request) ||
      request.headers.get("origin") !== new URL(request.url).origin
    )
      return fail("forbidden");
    if (!isSteppedUp(viewer.session, deps.now())) return fail("step_up_required");
    const config = userOAuth(deps.env);
    if (
      !config ||
      new URL(config.redirect).origin !== new URL(request.url).origin ||
      !(await crmMasterKey(deps.env)) ||
      !(await deps.signer())
    )
      return fail("not_ready");
    const body = (await readJsonBody(request, 1024)) as {
      connectionId?: string;
      revision?: number;
    } | null;
    if (
      !body ||
      typeof body.connectionId !== "string" ||
      !UUID.test(body.connectionId) ||
      typeof body.revision !== "number" ||
      !Number.isSafeInteger(body.revision)
    )
      return fail("invalid_request");
    const state = toHex(crypto.getRandomValues(new Uint8Array(32))),
      hash = await digest(state),
      now = deps.now();
    const { connectionId, revision } = body;
    if (
      !(await deps.withViewerTenant(
        (tx) =>
          startCrmOAuth(
            tx,
            connectionId,
            revision,
            hash,
            viewer.session.id,
            now,
            new Date(Math.min(now.getTime() + 300000, viewer.session.expiresAt.getTime())),
          ),
        viewer,
      ))
    )
      return fail("already_connected");
    return noStoreJson(200, { authorizationUrl: authorizationUrl(config, state) });
  } catch {
    return fail("server_error");
  }
}
export async function finishGrant(viewer: Viewer, request: Request, deps: CrmConnectionDeps) {
  const config = userOAuth(deps.env),
    url = new URL(request.url);
  if (!config || url.origin + url.pathname !== config.redirect || url.pathname !== CALLBACK)
    return fail("invalid_request");
  const redirect = (ok: boolean, warning?: string) =>
    new Response(null, {
      status: 303,
      headers: {
        location: `/settings/crm?hubspot=${ok ? (warning ?? "connected") : "failed"}`,
        "referrer-policy": "no-referrer",
        "cache-control": "no-store",
      },
    });
  try {
    if (viewer.role !== "owner" || !isSteppedUp(viewer.session, deps.now())) return redirect(false);
    const state = url.searchParams.get("state");
    if (!state || !/^[a-f0-9]{64}$/.test(state) || url.searchParams.getAll("state").length !== 1)
      return redirect(false);
    const hash = await digest(state),
      bound = await deps.withViewerTenant(
        (tx) => consumeCrmOAuth(tx, hash, viewer.session.id, deps.now()),
        viewer,
      );
    const code = url.searchParams.get("code");
    if (
      !bound ||
      !code ||
      code.length > 4096 ||
      url.searchParams.has("error") ||
      url.searchParams.getAll("code").length !== 1
    )
      return redirect(false);
    const signer = await deps.signer(),
      master = await crmMasterKey(deps.env);
    if (!signer || !master) return redirect(false);
    const grant = await exchangeGrant(
      config,
      { code },
      { portal: bound.portal, ...(bound.actor ? { actor: bound.actor } : {}) },
      deps.fetch,
      deps.now(),
    );
    const replaced = await deps.withViewerTenant(async (tx) => {
      const previous = await priorUserGrant(tx, bound.id, master);
      const activated = await activateCrmOAuth(tx, bound.id, bound.revision, grant, master, {
        signer,
        method: viewer.session.signInMethod,
        signedInAt: viewer.session.createdAt.toISOString(),
      });
      return { activated, previous };
    }, viewer);
    if (!replaced.activated) {
      // A concurrent callback may already have installed this exact refresh token.
      if (replaced.previous?.refresh !== grant.refresh)
        await revokeGrant(config, grant.refresh, deps.fetch).catch(() => {});
      return redirect(false);
    }
    if (
      replaced.previous &&
      replaced.previous.refresh !== grant.refresh &&
      !(await retire(replaced.previous.refresh, deps))
    )
      return redirect(true, "revoke_pending");
    return redirect(true);
  } catch {
    return redirect(false);
  }
}
