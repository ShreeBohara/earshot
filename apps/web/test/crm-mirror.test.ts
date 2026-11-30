import { uuidv7 } from "@earshot/core";
import { debriefDrafts, FAKE_TWENTY_API, FakeTwenty } from "@earshot/crm/testing";
import { twentyAdapter } from "@earshot/crm/twenty";
import {
  appendEvents,
  dueMirrors,
  MIRROR_INTERVAL_MS,
  pollMirror,
  rebuildProjections,
  schema,
  storedConnection,
  withTenant,
} from "@earshot/db";
import { NO_EVENTS } from "@earshot/events";
import { generateMasterKey, loadAuditSigningKey } from "@earshot/keys/server";
import { expect, it } from "vitest";
import type { Viewer } from "@/lib/auth/viewer-core";
import { localConnections } from "@/lib/crm-connections/local";
import { type CrmConnectionDeps, crmConnectionsRoute } from "@/lib/crm-connections/routes";
import { openPglite } from "@/lib/db/pglite";
import { loadInbox } from "@/lib/inbox/load";
import { devMirror } from "@/lib/mirror/dev";
import { loadCrmEntities } from "@/lib/voice/crm-rows";
import { parentIds } from "@/lib/voice/entities";

it("backfills a verified connection, links its family and shows an external change in the real inbox", async () => {
  const db = await openPglite({});
  try {
    const workspaceId = uuidv7(),
      userId = "mirror-owner";
    const tenant = { workspaceId, userId };
    const now = new Date();
    const viewer: Viewer = {
      user: {
        id: userId,
        name: "Mirror Owner",
        email: "mirror@example.test",
        emailVerified: true,
        image: null,
        createdAt: now,
      },
      workspaceId,
      workspaceName: "Mirror",
      role: "owner",
      session: {
        id: uuidv7(),
        createdAt: now,
        expiresAt: new Date(now.getTime() + 86400_000),
        signInMethod: "passkey",
      },
    };
    await db
      .insert(schema.user)
      .values({ id: userId, email: viewer.user.email, name: viewer.user.name });
    await db.insert(schema.workspaces).values({ id: workspaceId, name: "Mirror" });
    await db.insert(schema.workspaceMembers).values(tenant);
    const sourceStart = now.getTime() - 600_000;
    const fake = new FakeTwenty({ start: new Date(sourceStart).toISOString() });
    const companyId = crypto.randomUUID(),
      contactId = crypto.randomUUID();
    const external = async (path: string, method: string, body: unknown) => {
      const response = await fake.context().fetch(
        new Request(`${FAKE_TWENTY_API}/rest/${path}`, {
          method,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        { kind: "write" },
      );
      expect(response.ok, await response.clone().text()).toBe(true);
    };
    await external("companies", "POST", { id: companyId, name: "Mirror family" });
    await external("people", "POST", {
      id: contactId,
      name: { firstName: "Jamie", lastName: "Sato" },
      companyId,
      jobTitle: "Manager",
    });
    const env = {
      EARSHOT_TWENTY_ORIGINS: FAKE_TWENTY_API,
      EARSHOT_CRM_MASTER_KEY: generateMasterKey(),
    };
    const signing = await loadAuditSigningKey({}, { development: true });
    if (signing.status !== "development") throw Error("missing fixture signer");
    let connected = 0;
    const deps: CrmConnectionDeps = {
      env,
      connected: () => {
        connected++;
      },
      development: true,
      now: () => now,
      fetch: (r) => fake.fetch(r),
      signer: async () => signing.signer,
      withViewerTenant: (fn, v = viewer) =>
        withTenant(db, { workspaceId: v.workspaceId, userId: v.user.id }, (tx) => fn(tx, v)),
    };
    const app = "https://earshot.test";
    const created = await crmConnectionsRoute(
      viewer,
      new Request(`${app}/api/crm/connections`, {
        method: "POST",
        headers: { origin: app },
        body: JSON.stringify({ provider: "twenty", apiBase: FAKE_TWENTY_API, apiKey: fake.token }),
      }),
      deps,
    );
    expect(created.status).toBe(201);
    expect(connected).toBe(1);
    const { connection } = (await created.json()) as { connection: { id: string } };
    let tick = Date.now() + 10;
    const target = { workspaceId, connectionId: connection.id };
    const options = {
      db,
      adapter: twentyAdapter({ changesPageSize: 1 }),
      connect: localConnections({ db, crmEnv: () => env, fetch: (r) => fake.fetch(r) }),
      now: () => new Date(tick),
    };
    const binding = await withTenant(db, tenant, (tx) => storedConnection(tx, connection.id));
    expect(await dueMirrors(db, new Date(tick))).toEqual([target]);
    expect(await pollMirror(target, options)).toBe("advanced");
    expect(await pollMirror(target, options)).toBe("complete");
    expect(await pollMirror(target, options)).toBe("idle");
    const rows = await db.select().from(schema.crmEntities);
    const person = rows.find((r) => r.externalId === contactId),
      company = rows.find((r) => r.externalId === companyId);
    if (!person || !company) throw Error("missing imported records");
    expect(person.properties).toMatchObject({ title: "Manager", companyId });
    const ranked = await withTenant(db, tenant, (tx) => loadCrmEntities(tx, workspaceId, null));
    expect(parentIds(ranked).get(person.id)).toBe(company.id);
    const sessionId = uuidv7();
    await withTenant(db, tenant, async (tx) => {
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
            userId,
            startedAt: new Date(sourceStart + 30_000),
            proposals: [
              {
                proposalId: uuidv7(),
                reviewId: uuidv7(),
                type: "contact",
                fields: { title: "VP" },
                decision: null,
                target: { kind: "contact", entityId: person.id, name: person.name },
              },
            ],
          },
          uuidv7,
        ),
      );
      await rebuildProjections(tx, sessionId);
    });
    fake.advance(300_000);
    await external(`people/${contactId}`, "PATCH", { jobTitle: "Director" });
    tick += MIRROR_INTERVAL_MS;
    expect(await pollMirror(target, options)).toBe("advanced");
    expect(await pollMirror(target, options)).toBe("complete");
    const inbox = await withTenant(db, tenant, (tx) =>
      loadInbox(tx, tenant, { now: new Date(tick) }),
    );
    expect(inbox.entities[person.id]?.values?.title).toBe("Director");
    expect(inbox.sessions[0]?.proposals[0]?.crm?.moved.title?.base).toBe("Manager");
    const before = await db.select().from(schema.crmEntities);
    const history = await db.select().from(schema.crmEntityChanges);
    tick += MIRROR_INTERVAL_MS;
    expect(await pollMirror(target, options)).toBe("complete");
    expect(await db.select().from(schema.crmEntities)).toEqual(before);
    expect(await db.select().from(schema.crmEntityChanges)).toEqual(history);
    expect(await withTenant(db, tenant, (tx) => storedConnection(tx, connection.id))).toEqual(
      binding,
    );
    // A restarted development process discovers the persisted cursor and runs its due pass on startup.
    fake.advance(350_000);
    await external(`people/${contactId}`, "PATCH", { jobTitle: "Partner" });
    tick += MIRROR_INTERVAL_MS;
    const runner = devMirror({
      db,
      now: () => new Date(tick),
      crmEnv: () => env,
      fetch: (r) => fake.fetch(r),
    });
    try {
      await runner.tick();
      const latest = await withTenant(db, tenant, (tx) =>
        loadInbox(tx, tenant, { now: new Date(tick) }),
      );
      expect(latest.entities[person.id]?.values.title).toBe("Partner");
      expect(latest.sessions[0]?.proposals[0]?.crm?.moved.title?.base).toBe("Manager");
    } finally {
      runner.stop();
    }
  } finally {
    await db.$client.close();
  }
}, 90_000);
