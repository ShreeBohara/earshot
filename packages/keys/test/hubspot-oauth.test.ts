import { expect, it } from "vitest";
import { approvedCrmOrigin, userGrantPermits } from "../src/crm";
import {
  authorizationUrl,
  CALLBACK,
  exchangeGrant,
  GrantRejected,
  grantResolvers,
  HUBSPOT_SCOPES,
  userOAuth,
  verifyUserToken,
} from "../src/hubspot-oauth";

const env = {
  HUBSPOT_USER_CLIENT_ID: "local-client",
  HUBSPOT_USER_CLIENT_SECRET: "local-secret",
  HUBSPOT_USER_REDIRECT_URI: `https://earshot.example${CALLBACK}`,
};
const config = userOAuth(env);
if (!config) throw Error("valid fixture configuration expected");
const metadata = {
  active: true,
  token_use: "access_token",
  client_id: config.client,
  user_id: 10,
  hub_id: 20,
  scopes: HUBSPOT_SCOPES,
  signed_access_token: { isUserLevel: true },
};
it("pins exact CRM destinations, HTTPS redirect, consent origin and scope", () => {
  for (const provider of ["attio", "hubspot"])
    for (const base of [
      "http://127.0.0.1",
      "https://api.hubapi.com.evil.test",
      "https://api.attio.com/other",
    ])
      expect(approvedCrmOrigin(provider, base, {}, true)).toBeNull();
  for (const uri of [
    `http://earshot.example${CALLBACK}`,
    `${config.redirect}?x=1`,
    `${config.redirect}#callback`,
    `https://someone@earshot.example${CALLBACK}`,
  ])
    expect(userOAuth({ ...env, HUBSPOT_USER_REDIRECT_URI: uri })).toBeNull();
  const u = new URL(authorizationUrl(config, "state"));
  expect(u.origin + u.pathname).toBe("https://app.hubspot.com/oauth/authorize");
  expect(u.searchParams.get("scope")?.split(" ")).toEqual(HUBSPOT_SCOPES);
  expect(u.href).not.toContain(config.secret);
});
it("requires an active user-scoped grant for this app, account, actor, token use and every requested scope", async () => {
  const rejects = [
    { active: false },
    { token_use: "refresh_token" },
    { client_id: "other" },
    { hub_id: 21 },
    { user_id: 11 },
    { signed_access_token: {} },
    { scopes: HUBSPOT_SCOPES.slice(1) },
  ];
  for (const patch of rejects)
    await expect(
      verifyUserToken(config, "opaque", { portal: "20", actor: "10" }, async () =>
        Response.json({ ...metadata, ...patch }),
      ),
    ).rejects.toBeInstanceOf(GrantRejected);
});
it("treats a transient token endpoint failure as retryable and confines its credential to the POST body", async () => {
  const grant = {
    access: "access",
    refresh: "refresh",
    client: config.client,
    actor: "10",
    portal: "20",
    expires: 0,
  };
  const unavailable = async (req: Request) => {
    expect(req.url).toBe("https://api.hubapi.com/oauth/2026-09/token");
    expect(req.headers.has("authorization")).toBe(false);
    const form = new URLSearchParams(await req.text());
    expect(form.get("refresh_token")).toBe("refresh");
    expect(form.get("client_secret")).toBe(config.secret);
    return new Response(null, { status: 503 });
  };
  await expect(grantResolvers(env, unavailable, new Date()).refresh(grant)).rejects.toThrow(
    "unavailable",
  );
  await expect(
    exchangeGrant(
      config,
      { code: "opaque" },
      { portal: "20" },
      async () => new Response(null, { status: 401 }),
      new Date(),
    ),
  ).rejects.toBeInstanceOf(GrantRejected);
});
it("limits personal reads to exact records, marker lookups and parent activity associations", () => {
  const call = (path: string, method = "GET", kind = "read") =>
    userGrantPermits(new Request(`https://api.hubapi.com${path}`, { method }), kind);
  const root = "/crm/objects/2026-09/";
  expect(call(`${root}contacts/es_abcdefghijklmnopqrst?idProperty=earshot_write_id`)).toBe(true);
  expect(call(`${root}companies/12/associations/notes?limit=100`)).toBe(true);
  expect(call(`${root}notes/4?properties=hs_note_body`)).toBe(true);
  for (const path of [
    "contacts",
    "contacts/lookup?idProperty=email",
    "contacts/search",
    "contacts/12/associations/contacts",
  ])
    expect(call(root + path)).toBe(false);
  expect(call(`${root}contacts/12`, "PATCH", "write")).toBe(false);
  expect(call(`${root}companies/search`, "POST", "search")).toBe(false);
  expect(call(`${root}notes`, "POST", "write")).toBe(true);
});
