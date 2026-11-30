// Tenant-scoped metadata and deletion for legacy server-held AI keys.
import {
  type CredentialMeta,
  deleteCredential,
  listCredentials,
  type TenantContext,
  withTenant,
} from "@earshot/db";
import { isProviderId, type ProviderId } from "@earshot/keys/server";
import type { Viewer } from "../auth/viewer-core";
import type { AppDb } from "../db/types";
import type { Logger } from "../log";
import { noStoreJson, readJsonBody, refusal, refuseCrossSite, serverError } from "./http";
import { cleanKeyLabel, DEFAULT_KEY_LABEL, MAX_KEY_LABEL_LENGTH } from "./labels";
import type { VaultCredential, VaultDeletedResponse, VaultListResponse } from "./types";

export type KeyRouteDeps = { db: AppDb; log: Logger };
const MAX_BODY_BYTES = 1024;

const tenantOf = (viewer: Viewer): TenantContext => ({
  userId: viewer.user.id,
  workspaceId: viewer.workspaceId,
});

/**
 * The workspace's legacy key metadata for Settings → Keys.
 */
export async function vaultSnapshot(
  viewer: Viewer,
  deps: KeyRouteDeps,
): Promise<{ credentials: VaultCredential[] }> {
  // Listing needs no master key, so keys stored before the vault went off can still be removed.
  const rows = await withTenant(deps.db, tenantOf(viewer), (tx) => listCredentials(tx));
  return { credentials: rows.map(describeCredential) };
}

/** `GET /api/vault/credentials`. */
export async function listVaultRoute(
  viewer: Viewer,
  request: Request,
  deps: KeyRouteDeps,
): Promise<Response> {
  try {
    const refused = refuseCrossSite(request);
    if (refused) return refused;
    const rows = await withTenant(deps.db, tenantOf(viewer), (tx) => listCredentials(tx));
    const body: VaultListResponse = {
      vaultAvailable: false,
      credentials: rows.map(describeCredential),
    };
    return noStoreJson(200, body);
  } catch (error) {
    return vaultFailure(error, deps.log, "list");
  }
}

/**
 * `DELETE /api/vault/credentials`: empties a slot, named by the JSON body's provider and label.
 * Works while the vault is off, so keys stored earlier can always be removed.
 */
export async function deleteVaultRoute(
  viewer: Viewer,
  request: Request,
  deps: KeyRouteDeps,
): Promise<Response> {
  try {
    const refused = refuseCrossSite(request);
    if (refused) return refused;
    const slot = await readSlot(request);
    if (slot instanceof Response) return slot;
    const deleted = await withTenant(deps.db, tenantOf(viewer), (tx) => deleteCredential(tx, slot));
    if (deleted) deps.log.info("vault key removed", { provider: slot.provider });
    const body: VaultDeletedResponse = { ok: true, deleted };
    return noStoreJson(200, body);
  } catch (error) {
    return vaultFailure(error, deps.log, "remove");
  }
}

/**
 * The slot named in the JSON body, `{ provider, label? }`, or the 400 to answer. The label
 * defaults to `default` and cannot hold anything shaped like a key. Nothing from the
 * body is ever quoted back, and any other field in it, a key included, is ignored.
 */
async function readSlot(
  request: Request,
): Promise<{ provider: ProviderId; label: string } | Response> {
  const body = await readJsonBody(request, MAX_BODY_BYTES);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return refusal(400, "invalid_request", "Send a JSON body with the provider and label.");
  }
  const { provider, label = DEFAULT_KEY_LABEL } = body as { provider?: unknown; label?: unknown };
  if (typeof provider !== "string") {
    return refusal(400, "invalid_request", "Send a JSON body with the provider and label.");
  }
  if (!isProviderId(provider)) {
    return refusal(400, "unknown_provider", "Pick one of the providers Earshot supports.");
  }
  const clean = typeof label === "string" ? cleanKeyLabel(label) : null;
  if (!clean) {
    return refusal(
      400,
      "invalid_label",
      `A label must be 1 to ${MAX_KEY_LABEL_LENGTH} printable characters, and can't contain a key.`,
    );
  }
  return { provider, label: clean };
}

function vaultFailure(error: unknown, log: Logger, action: string): Response {
  if (error instanceof TypeError) {
    log.warn(`vault ${action} refused`, { error });
    return refusal(400, "invalid_request", "That request isn't valid.");
  }
  log.error(`vault ${action} failed`, { error });
  return serverError();
}

function describeCredential(row: CredentialMeta): VaultCredential {
  return {
    provider: row.provider,
    label: row.label,
    last4: row.last4,
    validatedAt: row.validatedAt ? new Date(row.validatedAt).toISOString() : null,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}
