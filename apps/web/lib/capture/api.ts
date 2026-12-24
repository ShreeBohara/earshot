// Session creation and direct browser speech credentials.
import type { SessionProviders } from "@earshot/core";
import { PROVIDER_ENDPOINTS } from "@earshot/core/provider-endpoints";
import {
  ASSEMBLYAI_ORIGIN,
  DEEPGRAM_ORIGIN,
  type TempCredential,
  VoiceError,
} from "@earshot/voice";
import type {
  CreateSessionResponse,
  MintProvider,
  VoiceRouteError,
  VoiceRouteErrorBody,
} from "../voice/types";

export type SessionFailure = {
  readonly ok: false;
  readonly error: VoiceRouteError | "network";
  readonly retryAfterSeconds?: number;
};

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function refusal(body: unknown): Partial<VoiceRouteErrorBody> {
  return typeof body === "object" && body !== null ? (body as Partial<VoiceRouteErrorBody>) : {};
}

/** `POST /api/sessions`: creates the session row and its first ticket. */
export async function createSession(
  fetchImpl: typeof fetch,
  providers: SessionProviders,
  selectedAccountId: string | null = null,
): Promise<({ readonly ok: true } & CreateSessionResponse) | SessionFailure> {
  let response: Response;
  try {
    response = await fetchImpl("/api/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mode: "debrief",
        engine: "cascaded",
        providers,
        ...(selectedAccountId ? { selectedAccountId } : {}),
      }),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return { ok: false, error: "network" };
  }
  const body = await readJson(response);
  if (response.status === 201 && body && typeof body === "object") {
    return { ok: true, ...(body as CreateSessionResponse) };
  }
  const { error, retryAfterSeconds } = refusal(body);
  return {
    ok: false,
    error: typeof error === "string" ? error : "server_error",
    ...(typeof retryAfterSeconds === "number" ? { retryAfterSeconds } : {}),
  };
}

/** Credentials are obtained on the device. Only a single-use AssemblyAI token enters a socket URL. */
export async function mintCredential(
  fetchImpl: typeof fetch,
  input: { provider: MintProvider; key: string; signal: AbortSignal },
): Promise<TempCredential> {
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  if (input.provider === "deepgram")
    return {
      provider: "deepgram",
      url: DEEPGRAM_ORIGIN,
      credential: input.key,
      expiresAt,
    };
  let response: Response;
  try {
    response = await fetchImpl(`${PROVIDER_ENDPOINTS.assemblyai.token}?expires_in_seconds=60`, {
      headers: { authorization: input.key },
      credentials: "omit",
      mode: "cors",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: input.signal,
    });
  } catch {
    throw new VoiceError("credential_failed", "This browser could not reach AssemblyAI directly.", {
      retryable: !input.signal.aborted,
    });
  }
  if (response.status === 401 || response.status === 403)
    throw new VoiceError("provider_rejected", "AssemblyAI refused this credential.");
  if (response.status === 429)
    throw new VoiceError("rate_limited", "AssemblyAI is limiting requests.", { retryable: true });
  const body = response.ok ? await readJson(response) : null;
  if (
    !body ||
    typeof body !== "object" ||
    !("token" in body) ||
    typeof body.token !== "string" ||
    !body.token ||
    body.token === input.key
  )
    throw new VoiceError("credential_failed", "AssemblyAI did not provide a streaming token.", {
      retryable: response.status >= 500,
    });
  return {
    provider: "assemblyai",
    url: ASSEMBLYAI_ORIGIN,
    credential: body.token,
    expiresAt,
  };
}
