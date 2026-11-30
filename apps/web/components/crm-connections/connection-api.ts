const URL = "/api/crm/connections";

export type ConnectionSummary = {
  id: string;
  provider: "twenty";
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
  invalid_request: "Check the workspace URL and enter the API key again.",
  origin_not_allowed:
    "This Twenty workspace URL is not allowed on this Earshot server. Ask your administrator to allow it.",
  invalid_credential: "Twenty rejected the API key. Enter a valid key for this workspace.",
  already_connected: "A connection already exists. Check the current workspace below.",
  not_found: "This connection has already been removed.",
  not_ready: "The server is not configured to make this change. Ask your administrator.",
  provider_unavailable:
    "Earshot couldn’t verify the workspace with Twenty. Check the URL and try again.",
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
): Promise<{ ok: true; connection: ConnectionSummary } | Refusal> {
  const response = await fetch(URL, {
    method: "POST",
    mode: "same-origin",
    redirect: "error",
    credentials: "same-origin",
    cache: "no-store",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "twenty", apiBase, apiKey }),
  });
  if (!response.ok) return refusal(response);
  const { connection } = (await response.json()) as { connection: ConnectionSummary };
  return { ok: true, connection };
}

export async function disconnect(id: string): Promise<{ ok: true } | Refusal> {
  const response = await fetch(`${URL}/${encodeURIComponent(id)}`, {
    method: "DELETE",
    mode: "same-origin",
    redirect: "error",
    credentials: "same-origin",
    cache: "no-store",
  });
  return response.ok ? { ok: true } : refusal(response);
}
