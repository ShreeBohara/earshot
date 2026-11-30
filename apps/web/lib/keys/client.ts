// Key checks contact only the selected provider. Earshot handles legacy vault row deletion.
import { last4, type ProviderId, validateKey } from "@earshot/keys";
import type { KeyProblem, KeyRouteErrorBody, VaultDeletedResponse } from "./types";
export type Failure = { ok: false; problem: KeyProblem; retryAfterSeconds?: number };
export type CheckResult = { ok: true; last4: string } | Failure;
export type RemoveResult = { ok: true; deleted: boolean } | Failure;

async function send(url: string, init: RequestInit): Promise<Response | Failure> {
  try {
    return await fetch(url, { ...init, credentials: "same-origin", cache: "no-store" });
  } catch {
    return { ok: false, problem: "network" };
  }
}

async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await response.json();
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A refusal from the routes (`{ error, message }`), or a generic failure for anything else. */
function failure(body: Record<string, unknown> | null): Failure {
  const refusal = body as Partial<KeyRouteErrorBody> | null;
  if (typeof refusal?.error === "string") {
    return {
      ok: false,
      problem: refusal.error,
      ...(typeof refusal.retryAfterSeconds === "number"
        ? { retryAfterSeconds: refusal.retryAfterSeconds }
        : {}),
    };
  }
  return { ok: false, problem: "server_error" };
}

export async function checkKey(provider: ProviderId, key: string): Promise<CheckResult> {
  const result = await validateKey(provider, key, (url, init) =>
    fetch(url, {
      ...init,
      headers: {
        ...init.headers,
        ...(provider === "anthropic"
          ? { "anthropic-dangerous-direct-browser-access": "true" }
          : {}),
      },
      mode: "cors",
      redirect: "error",
      referrerPolicy: "no-referrer",
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    }),
  );
  return result.ok ? { ok: true, last4: last4(key) } : { ok: false, problem: result.code };
}

/** Removes a key from the server vault. */
export async function removeFromVault(provider: string, label: string): Promise<RemoveResult> {
  const response = await send("/api/vault/credentials", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider, label }),
  });
  if (!(response instanceof Response)) return response;
  const body = await readJson(response);
  if (response.ok) return body as VaultDeletedResponse;
  return failure(body);
}
