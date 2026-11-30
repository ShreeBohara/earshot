import { randomUUID } from "node:crypto";
import { uuidv7 } from "@earshot/core";
import type { SyncParams } from "@earshot/crm/outbox";
import { approvalPayload, debriefDrafts, type FixtureProposal } from "@earshot/crm/testing";
import {
  appendEvents,
  dueMirrors,
  exportAuditChain,
  rebuildProjections,
  schema,
  storedConnection,
  withTenant,
  writeSessionReviews,
} from "@earshot/db";
import { NO_EVENTS } from "@earshot/events";
import {
  type AuditSigner,
  generateMasterKey,
  HUBSPOT_SCOPES,
  loadAuditSigningKey,
} from "@earshot/keys/server";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import type { MagicLinkMessage } from "@/lib/auth/email";
import { loadViewer } from "@/lib/auth/viewer-core";
import type { CrmConnectionDeps } from "@/lib/crm-connections/routes";
import { runSyncInProcess } from "@/lib/sync/dev-runner";
import type { WritePreview } from "@/lib/sync/review-plan";
import { connection as attio, FakeAttio } from "../../../packages/crm/test/attio/fixture";
import { FakeHubSpot } from "../../../packages/crm/test/hubspot/fixture";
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
  reviewDeps: undefined as unknown,
  providerCalls: 0,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ has: () => Boolean(scope.cookie) }),
  headers: async () => new Headers(scope.cookie ? { cookie: scope.cookie } : {}),
}));
vi.mock("@/lib/auth", () => ({ getAuth: async () => scope.auth }));
vi.mock("@/lib/db", () => ({ getDb: async () => scope.db }));
vi.mock("@/lib/crm-connections/deps", () => ({ crmConnectionDeps: () => scope.deps }));
vi.mock("@/lib/reviews/deps", () => ({ reviewRouteDeps: () => scope.reviewDeps }));
const { POST: preview } = await import("@/app/api/sessions/[id]/sync/preview/route");
const { POST: accept } = await import("@/app/api/sessions/[id]/reviews/route");
const { GET, POST } = await import("@/app/api/crm/connections/route");
const { PUT, DELETE } = await import("@/app/api/crm/connections/[id]/route");
const { withViewerTenant } = await import("@/lib/auth/viewer");
function request(method: string, body?: unknown, origin = ORIGIN) {
  return new Request(`${ORIGIN}/api/crm/connections`, {
    method,
    headers: { origin, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

const { POST: start } = await import("@/app/api/crm/hubspot/authorize/route");
const { GET: finish } = await import("@/app/api/crm/hubspot/callback/route");
const httpsOrigin = "https://earshot.example.test";
const redirect = `${httpsOrigin}/api/crm/hubspot/callback`;
type Tenant = { workspaceId: string; userId: string };
type Destination = { id: string; accountId: string };
async function sendApprovedNote(
  db: Awaited<ReturnType<typeof cloneDb>>,
  tenant: Tenant,
  connection: Destination,
  companyId: string,
  signer: AuditSigner,
  deps: CrmConnectionDeps,
  expected: "synced" | "failed" | "unavailable" = "synced",
  fields?: FixtureProposal["fields"],
  otherPortal?: Destination,
) {
  const entityId = randomUUID(),
    sessionId = randomUUID();
  const proposal: FixtureProposal = {
    proposalId: uuidv7(),
    reviewId: uuidv7(),
    type: fields ? "contact" : "note",
    target: { entityId, kind: fields ? "contact" : "company", name: "Example fixture company" },
    fields: fields ?? { body: "A verified connection in the local runner." },
    decision: null,
  };
  await withTenant(db, tenant, async (tx) => {
    await tx.insert(schema.crmEntities).values({
      id: entityId,
      workspaceId: tenant.workspaceId,
      connectionId: connection.id,
      kind: fields ? "contact" : "company",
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
  });
  const payload = approvalPayload(
    { ...proposal, decision: "approved" },
    tenant.userId,
    new Date(),
    { surface: "inbox" },
  );
  const { by, syncEligibleAt, ...review } = payload;
  const callsBeforeReview = scope.providerCalls;
  const context = { params: Promise.resolve({ id: sessionId }) };
  const previewDraft = () => preview(request("POST", { reviews: [review] }), context);
  const response = await previewDraft();
  let outcome: { ok: true; jobs: readonly SyncParams[] } | { ok: false };
  if (expected === "synced" || (expected === "failed" && !fields)) {
    expect(response.status, await response.clone().text()).toBe(200);
    const receipt = (await response.json()) as WritePreview;
    expect(receipt.accountId).toBe(connection.accountId);
    expect(receipt.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(receipt.requests).toHaveLength(1);
    expect(JSON.stringify(receipt.requests)).toContain(companyId);
    expect(JSON.stringify(receipt.requests)).toContain(
      "A verified connection in the local runner.",
    );
    const started: SyncParams[] = [];
    scope.reviewDeps = {
      withViewerTenant,
      mode: "development",
      env: {},
      log: memoryLogger(),
      now: () => new Date(),
      startSync: (jobs: SyncParams[]) => started.push(...jobs),
    };
    const signed = (hash: string) =>
      accept(request("POST", { reviews: [review], preview: { reviewId: review.reviewId, hash } }), {
        params: Promise.resolve({ id: sessionId }),
      });
    const rebindRecord = (destination: Destination) =>
      withTenant(db, tenant, (tx) =>
        tx
          .update(schema.crmEntities)
          .set({ connectionId: destination.id })
          .where(eq(schema.crmEntities.id, entityId)),
      );
    if (otherPortal) {
      // The company ID, request body and API origin are identical in both HubSpot portals.
      await rebindRecord(otherPortal);
      const changed = await previewDraft();
      expect(changed.status).toBe(200);
      const other = (await changed.json()) as WritePreview;
      expect(other).toMatchObject({
        provider: receipt.provider,
        accountId: otherPortal.accountId,
        requests: receipt.requests,
      });
      expect(other.accountId).not.toBe(receipt.accountId);
      expect(other.hash).not.toBe(receipt.hash);
      expect((await signed(receipt.hash)).status).toBe(409);
      await rebindRecord(connection);
    } else {
      expect((await signed("0".repeat(64))).status).toBe(409);
    }
    expect(started).toHaveLength(0);
    const accepted = await signed(receipt.hash);
    expect(accepted.status, await accepted.clone().text()).toBe(200);
    expect((await signed(receipt.hash)).status).toBe(200);
    const historical = () => preview(request("POST", { jobId: started[0]?.jobId }), context);
    expect(await (await historical()).json()).toEqual(receipt);
    if (otherPortal) {
      await rebindRecord(otherPortal);
      expect((await historical()).status).toBe(409);
      await rebindRecord(connection);
    }
    outcome = { ok: true, jobs: started };
  } else {
    expect(response.status).toBe(409);
    // Direct ordinary writer remains guarded even if a caller omits the preview.
    outcome = await withTenant(db, tenant, (tx) =>
      writeSessionReviews(
        tx,
        sessionId,
        { reviews: [payload], snoozes: [] },
        { signer, now: new Date(), newId: uuidv7 },
      ),
    );
  }
  expect(scope.providerCalls).toBe(callsBeforeReview);
  if (!outcome.ok) throw Error("review refused");
  if (expected === "unavailable") {
    expect(outcome.jobs).toHaveLength(0);
    return;
  }
  expect(outcome.jobs).toHaveLength(1);
  const [job] = outcome.jobs;
  if (!job) throw Error("missing job");
  const logger = memoryLogger();
  await runSyncInProcess(outcome.jobs, {
    db,
    crmEnv: () => deps.env,
    fetch: deps.fetch,
    log: logger,
    signer: deps.signer,
    sleep: async () => {},
  });
  const jobs = await db.select().from(schema.syncJobs).where(eq(schema.syncJobs.id, job.jobId));
  expect(jobs[0]).toMatchObject({ state: expected });
}
it.each(["attio", "hubspot"] as const)(
  "connects %s through Settings and delivers the approved note only to its company's provider ID",
  async (provider) => {
    const template = await migratedTemplate(),
      db = await cloneDb(template);
    try {
      const outbox: MagicLinkMessage[] = [],
        auth = testAuth({ db, outbox });
      const signing = await loadAuditSigningKey({}, { development: true });
      if (signing.status !== "development") throw Error("fixture signer unavailable");
      const fake = provider === "hubspot" ? new FakeHubSpot() : new FakeAttio();
      const apiBase = provider === "hubspot" ? "https://api.hubapi.com" : "https://api.attio.com";
      const env = {
        EARSHOT_CRM_MASTER_KEY: generateMasterKey(),
        HUBSPOT_USER_CLIENT_ID: "sample-client",
        HUBSPOT_USER_CLIENT_SECRET: randomUUID(),
        HUBSPOT_USER_REDIRECT_URI: redirect,
      };
      const apiKey = randomUUID(),
        otherPortalKey = randomUUID(),
        firstAccess = randomUUID(),
        secondAccess = randomUUID(),
        firstRefresh = randomUUID(),
        secondRefresh = randomUUID();
      let pauseIntrospection: (() => Promise<void>) | null = null;
      let level = "user",
        portal = 42,
        exchanges = 0,
        refreshes = 0,
        checks = 0,
        revoked = 0,
        personalWrites = 0;
      let now = Date.now(),
        acceptBearer = apiKey;
      const deps: CrmConnectionDeps = {
        env,
        development: true,
        withViewerTenant,
        now: () => new Date(now),
        signer: async () => signing.signer,
        fetch: async (req) => {
          scope.providerCalls++;
          expect(req.redirect).toBe("manual");
          const url = new URL(req.url);
          expect(url.origin).toBe(apiBase);
          if (url.pathname.startsWith("/oauth/")) {
            expect(url.search).toBe("");
            const form = new URLSearchParams(await req.text());
            expect(form.get("client_secret")).toBe(env.HUBSPOT_USER_CLIENT_SECRET);
            if (url.pathname.endsWith("/introspect")) {
              const pause = pauseIntrospection;
              pauseIntrospection = null;
              if (pause) await pause();
              checks++;
              expect([firstAccess, secondAccess]).toContain(form.get("token"));
              return Response.json({
                active: true,
                client_id: env.HUBSPOT_USER_CLIENT_ID,
                hub_id: portal,
                user_id: 19,
                token_use: "access_token",
                scopes: HUBSPOT_SCOPES,
                signed_access_token: { isUserLevel: true },
              });
            }
            if (url.pathname.endsWith("/revoke")) {
              revoked++;
              expect([firstRefresh, secondRefresh]).toContain(form.get("token"));
              return new Response(null, { status: 204 });
            }
            expect(url.pathname).toBe("/oauth/2026-09/token");
            if (form.get("grant_type") === "refresh_token") {
              refreshes++;
              expect(form.get("refresh_token")).toBe(firstRefresh);
              return Response.json({
                access_token: secondAccess,
                refresh_token: secondRefresh,
                expires_in: 1800,
              });
            }
            exchanges++;
            expect(form.get("redirect_uri")).toBe(redirect);
            return Response.json({
              access_token: firstAccess,
              refresh_token: firstRefresh,
              expires_in: 1,
            });
          }
          if (
            provider === "hubspot" &&
            req.headers.get("authorization") === `Bearer ${otherPortalKey}`
          ) {
            if (url.pathname === "/account-info/2026-09/details")
              return Response.json({ portalId: 91, companyCurrency: "USD" });
            expect(req.method).toBe("GET");
          } else expect(req.headers.get("authorization")).toBe(`Bearer ${acceptBearer}`);
          if (acceptBearer === secondAccess && req.method === "POST") personalWrites++;
          if (url.pathname === "/v2/self")
            return Response.json({
              active: true,
              token_level: level,
              workspace_id: attio.accountId,
              workspace_name: "Fixture",
              scope:
                "object_configuration:read user_management:read record_permission:read-write note:read-write task:read-write",
            });
          return fake.fetch(req);
        },
      };
      Object.assign(scope, { db, auth, deps, cookie: "" });
      const sign = async (email: string) => {
        const { cookie } = await signInByMagicLink(auth, outbox, email);
        scope.cookie = cookie;
        const v = await loadViewer({ auth, db, headers: withCookie(cookie) });
        if (!v) throw Error("missing viewer");
        return { cookie, tenant: { userId: v.user.id, workspaceId: v.workspaceId } };
      };
      const a = await sign("vendor-owner@example.test");
      const body = { provider, apiBase, apiKey };
      if (provider === "attio") {
        expect((await POST(request("POST", body), {})).status).toBe(403);
        level = "workspace";
      }
      const result = await POST(request("POST", body), {});
      expect(result.status, await result.clone().text()).toBe(201);
      const { connection } = (await result.json()) as {
        connection: Destination & { revision: number; authType: string };
      };
      expect(connection.authType).toBe(provider === "hubspot" ? "service_key" : "workspace_token");
      const target = await fake.make({ object: "company", name: "Example fixture company" });
      const other = await fake.make({ object: "company", name: "Different company" });
      let otherPortal: Destination | undefined;
      if (provider === "hubspot") {
        const connected = await POST(request("POST", { ...body, apiKey: otherPortalKey }), {});
        expect(connected.status).toBe(201);
        otherPortal = ((await connected.json()) as { connection: Destination }).connection;
        expect(otherPortal.accountId).toBe("91");
      }
      await sendApprovedNote(
        db,
        a.tenant,
        connection,
        target.ref.id,
        signing.signer,
        deps,
        "synced",
        undefined,
        otherPortal,
      );
      if (otherPortal)
        expect(
          (await DELETE(request("DELETE"), { params: Promise.resolve({ id: otherPortal.id }) }))
            .status,
        ).toBe(200);
      const notes = () => [...fake.rows.values()].filter((r) => r.ref.object === "note");
      expect(notes()).toHaveLength(1);
      expect(notes()[0]?.links).toEqual([target.ref]);
      expect(notes()[0]?.links).not.toContainEqual(other.ref);
      const b = await sign("other-owner@example.test");
      expect(await (await GET(request("GET"), {})).json()).toMatchObject({ connections: [] });
      if (provider === "attio") return;
      const c = { params: Promise.resolve({ id: connection.id }) };
      const initiate = () =>
        start(
          new Request(`${httpsOrigin}/api/crm/hubspot/authorize`, {
            method: "POST",
            headers: { origin: httpsOrigin, "content-type": "application/json" },
            body: JSON.stringify({ connectionId: connection.id, revision: connection.revision }),
          }),
          {},
        );
      const state = async () => {
        const r = await initiate();
        expect(r.status, await r.clone().text()).toBe(200);
        const u = new URL(((await r.json()) as { authorizationUrl: string }).authorizationUrl);
        expect(u.origin).toBe("https://app.hubspot.com");
        expect(u.searchParams.get("redirect_uri")).toBe(redirect);
        expect(u.href).not.toContain(env.HUBSPOT_USER_CLIENT_SECRET);
        return u.searchParams.get("state");
      };
      const callback = (v: string | null) =>
        finish(new Request(`${redirect}?code=sample-code&state=${v}`), {});
      expect((await initiate()).status).toBe(409);
      scope.cookie = a.cookie;
      const wrong = await state();
      scope.cookie = b.cookie;
      expect((await callback(wrong)).headers.get("location")).toContain("failed");
      scope.cookie = a.cookie;
      const newLogin = await sign("vendor-owner@example.test");
      expect((await callback(wrong)).headers.get("location")).toContain("failed");
      scope.cookie = a.cookie;
      now += 300001;
      expect((await callback(wrong)).headers.get("location")).toContain("failed");
      now -= 300001;
      expect(exchanges).toBe(0);
      scope.cookie = newLogin.cookie;
      const mismatch = await state();
      portal = 91;
      expect((await callback(mismatch)).headers.get("location")).toContain("failed");
      expect(revoked).toBe(1);
      portal = 42;
      const stale = await state();
      await db.update(schema.crmOAuthStates).set({ expiresAt: new Date(now - 1000) });
      expect((await callback(stale)).headers.get("location")).toContain("failed");
      expect(exchanges).toBe(1);
      const allowed = await state(),
        racing = await state();
      let entered = () => {},
        release = () => {};
      const pending = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const issued = new Promise<void>((resolve) => {
        release = resolve;
      });
      pauseIntrospection = async () => {
        entered();
        await issued;
      };
      const losingCallback = callback(racing);
      await pending;
      expect((await callback(allowed)).headers.get("location")).toContain("connected");
      expect((await callback(allowed)).headers.get("location")).toContain("failed");
      release();
      expect((await losingCallback).headers.get("location")).toContain("failed");
      expect(exchanges).toBe(3);
      expect(revoked).toBe(1); // The racing callback received the winner's identical refresh token.
      expect(await dueMirrors(db, new Date(Date.now() + 86400000))).toEqual([]);
      expect(
        await withTenant(db, { ...a.tenant, userId: b.tenant.userId }, (tx) =>
          storedConnection(tx, connection.id),
        ),
      ).toBeNull();
      expect(
        (await PUT(request("PUT", { ...body, revision: connection.revision }), c)).status,
      ).toBe(409);
      acceptBearer = secondAccess;
      const otherTarget = await fake.make({ object: "company", name: "Second linked company" });
      await sendApprovedNote(db, a.tenant, connection, otherTarget.ref.id, signing.signer, deps);
      expect(notes().map((n) => n.links)).toEqual([[target.ref], [otherTarget.ref]]);
      expect(refreshes).toBe(1);
      expect(checks).toBeGreaterThanOrEqual(3);
      expect(personalWrites).toBe(1);
      // A second Earshot owner of this very workspace also cannot send on the personal grant.
      const secondOwner = { workspaceId: a.tenant.workspaceId, userId: b.tenant.userId };
      await db.insert(schema.workspaceMembers).values({ ...secondOwner, role: "owner" });
      const third = await fake.make({ object: "company", name: "Different parent" });
      scope.cookie = b.cookie;
      await sendApprovedNote(
        db,
        secondOwner,
        connection,
        third.ref.id,
        signing.signer,
        deps,
        "unavailable",
      );
      scope.cookie = newLogin.cookie;
      const contact = await fake.make({
        object: "contact",
        name: "Shared Contact",
        title: "Director",
        email: "person@example.test",
        phone: "+12025550101",
        company: null,
      });
      const readsBefore = fake.calls.length;
      await sendApprovedNote(
        db,
        a.tenant,
        connection,
        contact.ref.id,
        signing.signer,
        deps,
        "failed",
        { title: "Partner" },
      );
      expect(fake.calls.length).toBe(readsBefore);
      // Removing grant scope/identity before a later mutation cannot authorize an existing job.
      portal = 99;
      const fourth = await fake.make({ object: "company", name: "Scope removed" });
      await sendApprovedNote(
        db,
        a.tenant,
        connection,
        fourth.ref.id,
        signing.signer,
        deps,
        "failed",
      );
      expect(personalWrites).toBe(1);
      expect(notes()).toHaveLength(2);
      portal = 42;
      const list = (await (await GET(request("GET"), {})).json()) as {
        connections: [{ revision: number; status: string }];
      };
      expect(list.connections[0].status).toBe("needs_reauth");
      acceptBearer = apiKey;
      const restored = await PUT(
        request("PUT", { ...body, revision: list.connections[0].revision }),
        c,
      );
      expect(restored.status, await restored.clone().text()).toBe(200);
      expect(revoked).toBe(2);
      expect(await dueMirrors(db, new Date(Date.now() + 86400000))).toMatchObject([
        { connectionId: connection.id },
      ]);
      expect((await DELETE(request("DELETE"), c)).status).toBe(200);
      const audit = await withTenant(db, a.tenant, (tx) => exportAuditChain(tx));
      const serialized = JSON.stringify([audit, await db.select().from(schema.syncJobs), list]);
      for (const secret of [
        apiKey,
        firstAccess,
        firstRefresh,
        secondAccess,
        secondRefresh,
        env.HUBSPOT_USER_CLIENT_SECRET,
      ])
        expect(serialized).not.toContain(secret);
      expect(
        audit.entries.find((r) => r.action === "crm.user_grant_connected")?.detail,
      ).toMatchObject({ grantOwnerId: a.tenant.userId, grantActorId: "19", accountId: "42" });
    } finally {
      await db.$client.close();
      await template.close();
    }
  },
  90000,
);
