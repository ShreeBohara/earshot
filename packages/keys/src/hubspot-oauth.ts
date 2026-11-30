import type { CrmEnvironment } from "./crm";
export const HUBSPOT_SCOPES = [
  "crm.objects.contacts.read",
  "crm.objects.contacts.write",
  "crm.objects.companies.read",
  "crm.objects.companies.write",
  "crm.objects.deals.read",
  "crm.objects.deals.write",
] as const;
const API = "https://api.hubapi.com/oauth/2026-09/token";
export const CALLBACK = "/api/crm/hubspot/callback";
export interface UserGrant {
  access: string;
  refresh: string;
  expires: number;
  portal: string;
  actor: string;
  client: string;
}
export class GrantRejected extends Error {}
export function userOAuth(env: CrmEnvironment) {
  const client = env.HUBSPOT_USER_CLIENT_ID?.trim(),
    secret = env.HUBSPOT_USER_CLIENT_SECRET?.trim(),
    redirect = env.HUBSPOT_USER_REDIRECT_URI?.trim();
  if (!client || !secret || !redirect) return null;
  try {
    const u = new URL(redirect);
    if (u.protocol !== "https:" || u.pathname !== CALLBACK || u.href !== u.origin + CALLBACK)
      return null;
  } catch {
    return null;
  }
  return { client, secret, redirect };
}
export function authorizationUrl(config: NonNullable<ReturnType<typeof userOAuth>>, state: string) {
  const u = new URL("https://app.hubspot.com/oauth/authorize");
  u.search = new URLSearchParams({
    client_id: config.client,
    redirect_uri: config.redirect,
    scope: HUBSPOT_SCOPES.join(" "),
    state,
  }).toString();
  return u.href;
}
type Config = NonNullable<ReturnType<typeof userOAuth>>;
type Send = (r: Request) => Promise<Response>;
async function form(config: Config, suffix: string, fields: Record<string, string>, send: Send) {
  const r = await send(
    new Request(API + suffix, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.client,
        client_secret: config.secret,
        ...fields,
      }).toString(),
    }),
  );
  if (!r.ok) {
    if ([400, 401, 403].includes(r.status)) throw new GrantRejected("HubSpot refused the grant");
    throw Error("HubSpot authorization unavailable");
  }
  return r;
}
function token(v: unknown): v is string {
  return (
    typeof v === "string" && v.length > 0 && v.length <= 16384 && /^[A-Za-z0-9._~+/=-]+$/.test(v)
  );
}
function providerId(v: unknown) {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0
    ? String(v)
    : typeof v === "string" && /^[1-9]\d*$/.test(v)
      ? v
      : null;
}
export async function exchangeGrant(
  config: Config,
  params: { code: string } | { refresh: string },
  expected: { portal: string; actor?: string },
  send: Send,
  now: Date,
): Promise<UserGrant> {
  const fields: Record<string, string> =
    "code" in params
      ? { grant_type: "authorization_code", code: params.code, redirect_uri: config.redirect }
      : { grant_type: "refresh_token", refresh_token: params.refresh };
  const response = (await (await form(config, "", fields, send)).json()) as {
    access_token?: unknown;
    refresh_token?: unknown;
    expires_in?: unknown;
  };
  if (
    !token(response.access_token) ||
    !token(response.refresh_token) ||
    typeof response.expires_in !== "number" ||
    !Number.isSafeInteger(response.expires_in) ||
    response.expires_in <= 0
  )
    throw new GrantRejected("Invalid HubSpot token response");
  try {
    const { actor, portal } = await verifyUserToken(config, response.access_token, expected, send);
    return {
      access: response.access_token,
      refresh: response.refresh_token,
      expires: now.getTime() + response.expires_in * 1000,
      actor,
      portal,
      client: config.client,
    };
  } catch (e) {
    await revokeGrant(config, response.refresh_token, send).catch(() => {});
    throw e;
  }
}
export async function revokeGrant(config: Config, refresh: string, send: Send) {
  await form(config, "/revoke", { token: refresh, token_type_hint: "refresh_token" }, send);
}

export async function verifyUserToken(
  config: Config,
  access: string,
  expected: { portal: string; actor?: string },
  send: Send,
) {
  const m = (await (
    await form(config, "/introspect", { token: access, token_type_hint: "access_token" }, send)
  ).json()) as {
    active?: boolean;
    client_id?: string;
    hub_id?: unknown;
    user_id?: unknown;
    token_use?: string;
    scopes?: string[];
    signed_access_token?: { isUserLevel?: boolean };
  };
  const actor = providerId(m.user_id),
    portal = providerId(m.hub_id);
  if (
    !actor ||
    !portal ||
    m.active !== true ||
    m.token_use !== "access_token" ||
    m.signed_access_token?.isUserLevel !== true ||
    m.client_id !== config.client ||
    portal !== expected.portal ||
    (expected.actor && actor !== expected.actor) ||
    !Array.isArray(m.scopes) ||
    !HUBSPOT_SCOPES.every((s) => m.scopes?.includes(s))
  )
    throw new GrantRejected("HubSpot grant does not match the account, app, user or permissions");
  return { actor, portal };
}
/** Refresh and per-mutation grant checks share one identity check with initial consent. */
export function grantResolvers(env: CrmEnvironment, send: Send, now: Date) {
  const config = userOAuth(env);
  return {
    async refresh(g: UserGrant) {
      if (!config || config.client !== g.client) return null;
      try {
        return await exchangeGrant(
          config,
          { refresh: g.refresh },
          { portal: g.portal, actor: g.actor },
          send,
          now,
        );
      } catch (e) {
        if (e instanceof GrantRejected) return null;
        throw e;
      }
    },
    async validate(g: UserGrant) {
      if (!config || config.client !== g.client) return false;
      try {
        await verifyUserToken(config, g.access, { portal: g.portal, actor: g.actor }, send);
        return true;
      } catch (e) {
        if (e instanceof GrantRejected) return false;
        throw e;
      }
    },
  };
}
