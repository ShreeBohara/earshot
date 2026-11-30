import { randomUUID } from "node:crypto";
import { uuidv7 } from "@earshot/core";
import {
  approvalPayload,
  debriefDrafts,
  FAKE_TWENTY_API,
  FakeTwenty,
  type FixtureProposal,
} from "@earshot/crm/testing";
import {
  appendEvents,
  ConnectionOwnerRequired,
  crmBearer,
  crmNeedsReauth,
  disconnectCrmConnection,
  exportAuditChain,
  type listCrmConnections,
  postgresSyncStore,
  rebuildProjections,
  rotateVaultKey,
  schema,
  storedConnection,
  verifyAuditExport,
  withTenant,
  writeSessionReviews,
} from "@earshot/db";
import { NO_EVENTS } from "@earshot/events";
import {
  crmMasterKey,
  generateMasterKey,
  importMasterKey,
  loadAuditSigningKey,
  twentyOrigin,
} from "@earshot/keys/server";
import { expect, it, vi } from "vitest";
import type { MagicLinkMessage } from "@/lib/auth/email";
import { loadViewer } from "@/lib/auth/viewer-core";
import type { CrmConnectionDeps } from "@/lib/crm-connections/routes";
import { runSyncInProcess } from "@/lib/sync/dev-runner";
import {
  cloneDb,
  memoryLogger,
  migratedTemplate,
  ORIGIN,
  signInByMagicLink,
  testAuth,
  withCookie,
} from "./support/harness";

const scope = vi.hoisted(() => ({
  cookie: "",
  db: undefined as unknown,
  auth: undefined as unknown,
  deps: undefined as unknown,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ has: () => Boolean(scope.cookie) }),
  headers: async () => new Headers(scope.cookie ? { cookie: scope.cookie } : {}),
}));
vi.mock("@/lib/auth", () => ({ getAuth: async () => scope.auth }));
vi.mock("@/lib/db", () => ({ getDb: async () => scope.db }));
vi.mock("@/lib/crm-connections/deps", () => ({ crmConnectionDeps: () => scope.deps }));
const { GET, POST } = await import("@/app/api/crm/connections/route");
const { DELETE } = await import("@/app/api/crm/connections/[id]/route");
const { withViewerTenant } = await import("@/lib/auth/viewer");
function request(method: string, body?: unknown, origin = ORIGIN) {
  return new Request(`${ORIGIN}/api/crm/connections`, {
    method,
    headers: { origin, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
it("connects, verifies, reads, revokes and verifies both signed audit entries through the normal routes", async () => {
  const template = await migratedTemplate();
  const db = await cloneDb(template);
  try {
    const outbox: MagicLinkMessage[] = [];
    const auth = testAuth({ db, outbox });
    const fake = new FakeTwenty();
    const env = {
      EARSHOT_CRM_MASTER_KEY: generateMasterKey(),
      EARSHOT_TWENTY_ORIGINS: FAKE_TWENTY_API,
    };
    const signing = await loadAuditSigningKey({}, { development: true });
    if (signing.status !== "development") throw Error("test signer unavailable");
    const apiKey = fake.token;
    const body = { provider: "twenty", apiBase: FAKE_TWENTY_API, apiKey };
    let now = Date.now();
    let redirects = false;
    let auditUp = true;
    const destinations: string[] = [];
    const deps: CrmConnectionDeps = {
      env,
      withViewerTenant,
      now: () => new Date(now),
      development: true,
      signer: async () => (auditUp ? signing.signer : null),
      fetch: async (req) => {
        expect(req.redirect).toBe("manual");
        destinations.push(new URL(req.url).origin);
        return redirects
          ? new Response(null, { status: 307, headers: { location: "https://other.test" } })
          : fake.fetch(req);
      },
    };
    Object.assign(scope, { auth, db, deps, cookie: "" });
    expect((await GET(request("GET"), {})).status).toBe(401);
    const first = await signInByMagicLink(auth, outbox, "owner-a@example.test");
    scope.cookie = first.cookie;
    const a = await loadViewer({ auth, db, headers: withCookie(first.cookie) });
    if (!a) throw Error("missing test owner");
    now = a.session.createdAt.getTime();
    const tenant = { workspaceId: a.workspaceId, userId: a.user.id };
    expect(await (await GET(request("GET"), {})).json()).toMatchObject({
      ready: true,
      canManage: true,
      steppedUp: true,
      connections: [],
    });
    expect((await POST(request("POST", body, "https://other.test"), {})).status).toBe(403);
    now += 301_000;
    expect(await (await POST(request("POST", body), {})).json()).toMatchObject({
      error: "step_up_required",
    });
    now -= 301_000;
    auditUp = false;
    expect((await POST(request("POST", body), {})).status).toBe(503);
    auditUp = true;
    expect(
      await (await POST(request("POST", { ...body, apiBase: "http://127.0.0.1:2222" }), {})).json(),
    ).toMatchObject({ error: "origin_not_allowed" });
    expect(destinations).toHaveLength(0);
    redirects = true;
    expect((await POST(request("POST", body), {})).status).toBe(503);
    redirects = false;
    expect((await POST(request("POST", { ...body, apiKey: randomUUID() }), {})).status).toBe(401);
    const good = await POST(request("POST", body), {});
    expect(good.status, await good.clone().text()).toBe(201);
    const { connection } = (await good.json()) as {
      connection: Awaited<ReturnType<typeof listCrmConnections>>[number];
    };
    expect(connection).toMatchObject({
      provider: "twenty",
      apiBase: FAKE_TWENTY_API,
      accountId: fake.workspace.id,
      status: "active",
    });
    expect(JSON.stringify(connection)).not.toContain(apiKey);
    expect(new Set(destinations)).toEqual(new Set([FAKE_TWENTY_API]));
    expect((await POST(request("POST", body), {})).status).toBe(409);
    const current = await withTenant(db, tenant, (tx) => storedConnection(tx, connection.id));
    expect(current).toMatchObject({
      id: connection.id,
      accountId: connection.accountId,
      apiBase: connection.apiBase,
      mapping: { version: 1 },
    });
    const companyId = randomUUID(),
      entityId = randomUUID(),
      sessionId = randomUUID();
    const company = await fake.context().fetch(
      new Request(`${FAKE_TWENTY_API}/rest/companies`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: companyId, name: "Example fixture company" }),
      }),
      { kind: "write" },
    );
    expect(company.ok).toBe(true);
    const proposal: FixtureProposal = {
      proposalId: uuidv7(),
      reviewId: uuidv7(),
      type: "note",
      target: { entityId, kind: "company", name: "Example fixture company" },
      fields: { body: "A verified connection in the local runner." },
      decision: null,
    };
    const outcome = await withTenant(db, tenant, async (tx) => {
      await tx.insert(schema.crmEntities).values({
        id: entityId,
        workspaceId: tenant.workspaceId,
        connectionId: connection.id,
        kind: "company",
        externalId: companyId,
        name: "Example fixture company",
      });
      await tx
        .insert(schema.sessions)
        .values({ id: sessionId, ...tenant, mode: "debrief", engine: "cascaded" });
      await appendEvents(
        tx,
        sessionId,
        NO_EVENTS,
        debriefDrafts(
          {
            sessionId,
            userId: tenant.userId,
            startedAt: new Date(Date.now() - 300_000),
            proposals: [proposal],
          },
          uuidv7,
        ),
      );
      await rebuildProjections(tx, sessionId);
      const at = new Date();
      return writeSessionReviews(
        tx,
        sessionId,
        {
          reviews: [
            approvalPayload({ ...proposal, decision: "approved" }, tenant.userId, at, {
              surface: "inbox",
            }),
          ],
          snoozes: [],
        },
        { signer: signing.signer, now: at, newId: uuidv7 },
      );
    });
    if (!outcome.ok) throw Error("review refused");
    expect(outcome.jobs).toHaveLength(1);
    const logger = memoryLogger();
    await runSyncInProcess(outcome.jobs, {
      db,
      crmEnv: () => env,
      fetch: deps.fetch,
      log: logger,
      signer: deps.signer,
      sleep: async () => {},
    });
    expect((await db.select().from(schema.syncJobs))[0]?.state).toBe("synced");
    expect(fake.rows("notes")).toHaveLength(1);
    expect(fake.rows("noteTargets")).toMatchObject([
      { noteId: fake.rows("notes")[0]?.id, targetCompanyId: companyId },
    ]);
    expect(logger.lines.join(" ")).not.toContain(apiKey);
    const binding = { ...connection, workspaceId: tenant.workspaceId };
    const master = await crmMasterKey(env);
    if (!master) throw Error("test key unavailable");
    expect(await withTenant(db, tenant, (tx) => crmBearer(tx, binding, master))).toBe(apiKey);
    const legacyRotation = await rotateVaultKey(
      db,
      await importMasterKey(generateMasterKey()),
      await importMasterKey(generateMasterKey()),
      { dryRun: true },
    );
    expect(legacyRotation.crmConnections).toBe(0);
    for (const changed of [
      { id: randomUUID() },
      { provider: "attio" },
      { apiBase: "https://other.test" },
      { accountId: randomUUID() },
      { workspaceId: randomUUID() },
    ])
      expect(
        await withTenant(db, tenant, (tx) => crmBearer(tx, { ...binding, ...changed }, master)),
      ).toBeNull();
    expect(
      await withTenant(db, tenant, (tx) =>
        postgresSyncStore(tx, tenant.workspaceId).connection(connection.id),
      ),
    ).toEqual(current);
    await expect(
      withTenant(db, { ...tenant, userId: "absent-member" }, (tx) =>
        disconnectCrmConnection(tx, connection.id, {
          signer: signing.signer,
          method: "magic_link",
          signedInAt: new Date().toISOString(),
        }),
      ),
    ).rejects.toBeInstanceOf(ConnectionOwnerRequired);
    await withTenant(db, tenant, (tx) => crmNeedsReauth(tx, { ...binding, id: randomUUID() }));
    expect(await withTenant(db, tenant, (tx) => crmBearer(tx, binding, master))).toBe(apiKey);
    await withTenant(db, tenant, (tx) => crmNeedsReauth(tx, binding));
    expect(await withTenant(db, tenant, (tx) => crmBearer(tx, binding, master))).toBeNull();
    expect(await (await GET(request("GET"), {})).json()).toMatchObject({
      connections: [{ id: connection.id, status: "needs_reauth" }],
    });
    const second = await signInByMagicLink(auth, outbox, "owner-b@example.test");
    scope.cookie = second.cookie;
    const context = { params: Promise.resolve({ id: connection.id }) };
    expect(await (await GET(request("GET"), {})).json()).toMatchObject({ connections: [] });
    expect((await DELETE(request("DELETE"), context)).status).toBe(404);
    scope.cookie = first.cookie;
    now += 301_000;
    expect((await DELETE(request("DELETE"), context)).status).toBe(403);
    now -= 301_000;
    env.EARSHOT_CRM_MASTER_KEY = "";
    expect(await (await GET(request("GET"), {})).json()).toMatchObject({
      ready: false,
      connections: [{ id: connection.id }],
    });
    expect((await DELETE(request("DELETE"), context)).status).toBe(200);
    expect(await withTenant(db, tenant, (tx) => crmBearer(tx, binding, master))).toBeNull();
    expect(await withTenant(db, tenant, (tx) => storedConnection(tx, connection.id))).toBeNull();
    const [erased] = await db.select().from(schema.crmConnections);
    expect(erased?.wrappedDek).toHaveLength(0);
    const audit = await withTenant(db, tenant, (tx) => exportAuditChain(tx));
    expect(JSON.stringify(audit)).not.toContain(apiKey);
    expect(audit.entries.map((r) => r.action)).toEqual(
      expect.arrayContaining(["crm.connected", "crm.disconnected"]),
    );
    expect(audit.checkpoints.filter((row) => row.request === "connection")).toHaveLength(2);
    expect(
      (
        await verifyAuditExport(
          {
            format: "earshot.account-export",
            audit: { form: 1, keys: [signing.signer.publicKey] },
            workspaces: [
              {
                id: a.workspaceId,
                tables: { audit_log: audit.entries, audit_checkpoints: audit.checkpoints },
              },
            ],
          },
          { keys: [signing.signer.publicKey], allowDevelopmentKey: true },
        )
      ).ok,
    ).toBe(true);
  } finally {
    await db.$client.close();
    await template.close();
  }
}, 90_000);
it("accepts only approved canonical origins and restricts loopback fixtures to development", () => {
  const env = {
    EARSHOT_TWENTY_ORIGINS: `${FAKE_TWENTY_API},http://127.0.0.1:3210,https://127.0.0.1,https://host.local`,
  };
  expect(twentyOrigin(FAKE_TWENTY_API, env, false)).toBe(FAKE_TWENTY_API);
  expect(twentyOrigin("http://127.0.0.1:3210", env, true)).toBe("http://127.0.0.1:3210");
  for (const value of [
    "http://127.0.0.1:3210",
    "https://127.0.0.1",
    "https://host.local",
    `${FAKE_TWENTY_API}/x`,
    `${FAKE_TWENTY_API}?k=1`,
    "https://user@twenty.fake.test",
    "https://unapproved.test",
  ])
    expect(twentyOrigin(value, env, false)).toBeNull();
});
