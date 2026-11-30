import { importMasterKey } from "./vault";

export interface CrmEnvironment {
  readonly HUBSPOT_USER_CLIENT_ID?: string | undefined;
  readonly HUBSPOT_USER_CLIENT_SECRET?: string | undefined;
  readonly HUBSPOT_USER_REDIRECT_URI?: string | undefined;
  readonly EARSHOT_CRM_MASTER_KEY?: string | undefined;
  readonly EARSHOT_TWENTY_ORIGINS?: string | undefined;
}
export async function crmMasterKey(env: CrmEnvironment): Promise<CryptoKey | null> {
  const key = env.EARSHOT_CRM_MASTER_KEY?.trim();
  return key ? importMasterKey(key) : null;
}
export interface CrmIdentity {
  readonly workspaceId: string;
  readonly id: string;
  readonly provider: string;
  readonly accountId: string;
  readonly apiBase: string;
}
export function crmKeyContext(binding: CrmIdentity): string {
  return JSON.stringify([
    "earshot:crm:v1",
    binding.workspaceId,
    binding.id,
    binding.provider,
    binding.accountId,
    binding.apiBase,
  ]);
}
/** An operator must approve each exact origin. Only local development can name the literal loopback fixture. */
export function twentyOrigin(
  input: string,
  env: CrmEnvironment,
  development: boolean,
): string | null {
  try {
    const url = new URL(input);
    if (input !== url.origin && input !== `${url.origin}/`) return null;
    const allowed = env.EARSHOT_TWENTY_ORIGINS?.split(",").map((s) => s.trim()) ?? [];
    if (!allowed.includes(url.origin)) return null;
    if (development && url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port)
      return url.origin;
    if (
      url.protocol !== "https:" ||
      url.port ||
      !url.hostname.includes(".") ||
      !/^[a-z][a-z0-9-]*$/i.test(url.hostname.split(".").at(-1) ?? "") ||
      url.hostname.endsWith(".localhost") ||
      url.hostname.endsWith(".local") ||
      url.hostname.endsWith(".internal")
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}
export function approvedCrmOrigin(
  provider: string,
  input: string,
  env: CrmEnvironment,
  development: boolean,
): string | null {
  if (provider === "twenty") return twentyOrigin(input, env, development);
  const origin =
    provider === "hubspot"
      ? "https://api.hubapi.com"
      : provider === "attio"
        ? "https://api.attio.com"
        : null;
  return origin === input ? origin : null;
}
/** Attach a credential solely to requests for the verified origin. Never follow provider redirects. */
export async function fetchBoundCrm(
  request: Request,
  origin: string,
  credential: { readonly header: string; readonly value: string },
  send: (request: Request) => Promise<Response>,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.origin !== origin || url.username || url.password)
    throw new Error("Invalid CRM destination");
  const headers = new Headers();
  const type = request.headers.get("content-type");
  if (type) headers.set("content-type", type);
  headers.set(credential.header, credential.value);
  const response = await send(new Request(request, { headers, redirect: "manual" }));
  return response.status >= 300 && response.status < 400
    ? new Response(null, { status: 502 })
    : response;
}

/** The personal grant supports approved creates and association PUTs. Field comparisons and shared polling use workspace credentials. */
export function userGrantPermits(request: Request, kind: string): boolean {
  const url = new URL(request.url),
    path = url.pathname;
  if (kind === "read") {
    if (request.method !== "GET") return false;
    if (url.searchParams.has("idProperty")) {
      return (
        url.searchParams.getAll("idProperty").length === 1 &&
        url.searchParams.get("idProperty") === "earshot_write_id" &&
        /^\/crm\/objects\/2026-09\/(contacts|companies|deals)\/es_[a-z2-7]{20}$/.test(path)
      );
    }
    return (
      /^\/crm\/objects\/2026-09\/(contacts|companies|deals|notes|tasks|meetings)\/[0-9]+$/.test(
        path,
      ) ||
      /^\/crm\/objects\/2026-09\/(contacts|companies|deals)\/[0-9]+\/associations\/(notes|tasks|meetings)$/.test(
        path,
      )
    );
  }
  if (url.search) return false;
  if (kind !== "write") return false;
  return (
    (request.method === "POST" &&
      (/^\/crm\/objects\/2026-09\/(notes|tasks|meetings)$/.test(path) ||
        /^\/crm\/objects\/2026-09\/(contacts|companies|deals)\/batch\/upsert$/.test(path))) ||
    (request.method === "PUT" &&
      /^\/crm\/objects\/2026-09\/(contacts|deals)\/[0-9]+\/associations\/companies\/[0-9]+$/.test(
        path,
      ))
  );
}
