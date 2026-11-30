const URL = "/api/crm/connections";

export type ConnectionSummary = {
  id: string;
  provider: "twenty" | "hubspot" | "attio";
  authType?: string;
  canAuthorizePersonal?: boolean;
  revision?: number;
  apiBase: string;
  accountName: string;
  accountId: string;
  status: "active" | "needs_reauth";
  createdAt: string;
};

export type ConnectionSettings = {
  connections: ConnectionSummary[];
  canManage: boolean;
  ready: boolean;
  providers?: { twenty: boolean; hubspot: boolean; attio: boolean; oauth: boolean };
  steppedUp: boolean;
  stepUpEndsAt: string;
};

export async function readConnections(signal?: AbortSignal): Promise<ConnectionSettings> {
  const response = await fetch(URL, { signal, cache: "no-store", credentials: "same-origin" });
  if (!response.ok) throw new Error("Could not load connections.");
  return response.json();
}

// Only these local messages reach the page. An upstream error can include request details.
const REFUSALS = {
  forbidden: "Only a workspace owner can manage CRM connections.",
  step_up_required: "Sign in again to change this connection.",
  missing_permissions: "Use a workspace credential with access to CRM records, notes and tasks.",
  invalid_request: "Check the workspace URL and enter the API key again.",
  origin_not_allowed:
    "This Twenty workspace URL is not allowed on this Earshot server. Ask your administrator to allow it.",
  invalid_credential: "The CRM rejected the credential. Enter a valid workspace credential.",
  already_connected: "A connection already exists. Check the current workspace below.",
  not_found: "This connection has already been removed.",
  not_ready: "The server is not configured to make this change. Ask your administrator.",
  provider_unavailable:
    "Earshot couldn’t verify the CRM workspace. Check the connection details and try again.",
} as const;

export type Refusal = { ok: false; code: string; message: string };

async function refusal(response: Response): Promise<Refusal> {
  const body: unknown = await response.json().catch(() => null);
  const code = body && typeof body === "object" && "error" in body ? body.error : "";
  if (typeof code === "string" && Object.hasOwn(REFUSALS, code)) {
    return { ok: false, code, message: REFUSALS[code as keyof typeof REFUSALS] };
  }
  return {
    ok: false,
    code: "unknown",
    message: "Earshot couldn’t confirm the change. Reload to check the connection.",
  };
}

export async function connect(
  apiBase: string,
  apiKey: string,
  provider: ConnectionSummary["provider"] = "twenty",
  existing?: ConnectionSummary,
): Promise<{ ok: true; providerRevoked?: boolean; connection: ConnectionSummary } | Refusal> {
  const response = await fetch(existing ? `${URL}/${encodeURIComponent(existing.id)}` : URL, {
    method: existing ? "PUT" : "POST",
    mode: "same-origin",
    redirect: "error",
    credentials: "same-origin",
    cache: "no-store",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      provider,
      apiBase,
      apiKey,
      ...(existing ? { revision: existing.revision } : {}),
    }),
  });
  if (!response.ok) return refusal(response);
  const { connection, providerRevoked } = (await response.json()) as {
    connection: ConnectionSummary;
    providerRevoked?: boolean;
  };
  return {
    ok: true,
    connection,
    ...(typeof providerRevoked === "boolean" ? { providerRevoked } : {}),
  };
}

export async function disconnect(
  id: string,
): Promise<{ ok: true; providerRevoked?: boolean } | Refusal> {
  const response = await fetch(`${URL}/${encodeURIComponent(id)}`, {
    method: "DELETE",
    mode: "same-origin",
    redirect: "error",
    credentials: "same-origin",
    cache: "no-store",
  });
  if (!response.ok) return refusal(response);
  const { providerRevoked } = (await response.json()) as { providerRevoked?: boolean };
  return { ok: true, ...(typeof providerRevoked === "boolean" ? { providerRevoked } : {}) };
}

export async function switchToUser(
  connection: ConnectionSummary,
): Promise<Refusal | { ok: true; location: string }> {
  const response = await fetch("/api/crm/hubspot/authorize", {
    method: "POST",
    mode: "same-origin",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ connectionId: connection.id, revision: connection.revision }),
  });
  if (!response.ok) return refusal(response);
  const { authorizationUrl } = (await response.json()) as { authorizationUrl: string };
  const u = new globalThis.URL(authorizationUrl);
  if (u.origin !== "https://app.hubspot.com" || u.pathname !== "/oauth/authorize")
    throw Error("Invalid authorization destination");
  return { ok: true, location: u.href };
}
