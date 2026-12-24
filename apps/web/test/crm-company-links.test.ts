// Which company a contact and a deal belong to, from HubSpot and Attio to the account page
// (docs/adr/0080): an account that was connected before Earshot read those links gets them at its
// next check, without connecting again.
import { randomUUID } from "node:crypto";
import { uuidv7 } from "@earshot/core";
import { attioAdapter } from "@earshot/crm/attio";
import { hubspotAdapter } from "@earshot/crm/hubspot";
import { MIRROR_INTERVAL_MS, pollMirror, schema, withTenant } from "@earshot/db";
import { generateMasterKey, loadAuditSigningKey } from "@earshot/keys/server";
import { eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { loadAccount } from "@/lib/accounts/load";
import type { Viewer } from "@/lib/auth/viewer-core";
import { localConnections } from "@/lib/crm-connections/local";
import { type CrmConnectionDeps, crmConnectionsRoute } from "@/lib/crm-connections/routes";
import { loadCrmEntities } from "@/lib/voice/crm-rows";
import { parentIds } from "@/lib/voice/entities";
import { FakeAttio } from "../../../packages/crm/test/attio/fixture";
import { FakeHubSpot } from "../../../packages/crm/test/hubspot/fixture";
import { cloneDb, migratedTemplate, ORIGIN } from "./support/harness";

const { crmConnections, crmEntities, crmEntityChanges } = schema;
const lastYear = new Date("2025-06-01T09:00:00Z");
const providers = [
  {
    provider: "hubspot",
    apiBase: "https://api.hubapi.com",
    adapter: hubspotAdapter(),
    fake: () => new FakeHubSpot(),
    // Where a pass that knew no links ended: everything until then was read.
    cursor: JSON.stringify({ v: 1, until: Date.now(), finished: true }),
  },
  {
    provider: "attio",
    apiBase: "https://api.attio.com",
    adapter: attioAdapter(),
    fake: () => new FakeAttio(),
    cursor: "full:v1",
  },
] as const;

it.each(providers)(
  "brings a connected $provider account's people and deals to its account page",
  async (crm) => {
    const db = await cloneDb(await migratedTemplate());
    try {
      const workspaceId = uuidv7();
      const viewer: Viewer = {
        user: {
          id: "links-owner",
          name: "Links Owner",
          email: "links@example.test",
          emailVerified: true,
          image: null,
          createdAt: lastYear,
        },
        workspaceId,
        workspaceName: "Links",
        role: "owner",
        session: {
          id: uuidv7(),
          createdAt: new Date(),
          expiresAt: new Date(Date.now() + 86_400_000),
          signInMethod: "passkey",
        },
      };
      const tenant = { workspaceId, userId: viewer.user.id };
      await db
        .insert(schema.user)
        .values({ id: tenant.userId, email: viewer.user.email, name: viewer.user.name });
      await db.insert(schema.workspaces).values({ id: workspaceId, name: "Links" });
      await db.insert(schema.workspaceMembers).values(tenant);

      const fake = crm.fake();
      const company = (await fake.make({ object: "company", name: "Example fixture company" })).ref;
      const person = { title: "Buyer", email: "dana@example.test", phone: "+13125550105" };
      await fake.make({ object: "contact", name: "Dana", ...person, company });
      await fake.make({
        object: "contact",
        name: "Alex",
        ...person,
        email: "alex@example.test",
        company: null,
      });
      const [stage] = (await crm.adapter.schema(fake.context())).stages;
      if (!stage) throw Error("no fixture stage");
      await fake.make({
        object: "deal",
        name: "Renewal",
        stage,
        amount: 900,
        closeDate: "2027-01-31",
        company,
      });
      // Nothing has touched these records in the CRM since last year.
      if (fake instanceof FakeHubSpot)
        for (const row of fake.rows.values()) row.created = row.updated = lastYear.getTime();
      else for (const row of fake.rows.values()) row.created = row.updated = lastYear.toISOString();

      const env = { EARSHOT_CRM_MASTER_KEY: generateMasterKey() };
      const signing = await loadAuditSigningKey({}, { development: true });
      if (signing.status !== "development") throw Error("missing fixture signer");
      const fetch = (request: Request) => fake.fetch(request);
      const deps: CrmConnectionDeps = {
        env,
        development: true,
        now: () => new Date(),
        fetch,
        signer: async () => signing.signer,
        withViewerTenant: (fn, v = viewer) =>
          withTenant(db, { workspaceId: v.workspaceId, userId: v.user.id }, (tx) => fn(tx, v)),
      };
      const created = await crmConnectionsRoute(
        viewer,
        new Request(`${ORIGIN}/api/crm/connections`, {
          method: "POST",
          headers: { origin: ORIGIN },
          body: JSON.stringify({
            provider: crm.provider,
            apiBase: crm.apiBase,
            apiKey: randomUUID(),
          }),
        }),
        deps,
      );
      expect(created.status, await created.clone().text()).toBe(201);
      const { connection } = (await created.json()) as { connection: { id: string } };
      let tick = Date.now() + 10;
      const poll = async () => {
        const options = {
          db,
          adapter: crm.adapter,
          connect: localConnections({ db, crmEnv: () => env, fetch }),
          now: () => new Date(tick),
        };
        const target = { workspaceId, connectionId: connection.id };
        expect(await pollMirror(target, options)).toBe("complete");
        tick += MIRROR_INTERVAL_MS;
      };
      const page = () =>
        withTenant(db, tenant, async (tx) => {
          const rows = await tx.select().from(crmEntities);
          const id = (name: string) => rows.find((row) => row.name === name)?.id ?? "";
          const account = await loadAccount(tx, tenant, id("Example fixture company"), {
            now: new Date(tick),
          });
          const parents = parentIds(await loadCrmEntities(tx, workspaceId, null));
          const told = account?.timeline.items.flatMap((item) =>
            item.kind === "change" ? [item.change.field] : [],
          );
          expect(told, "an id says nothing to a person").not.toContain("companyId");
          return {
            people: account?.people.map((p) => p.name),
            deals: account?.account.deals.map((deal) => deal.name),
            matched: ["Dana", "Alex", "Renewal"].filter(
              (name) => parents.get(id(name)) === id("Example fixture company"),
            ),
          };
        });
      const linked = { people: ["Dana"], deals: ["Renewal"], matched: ["Dana", "Renewal"] };
      await poll();
      expect(await page()).toEqual(linked);

      // The copy as it was before: no record says which company it belongs to.
      await db
        .update(crmEntities)
        .set({ properties: sql`${crmEntities.properties} - 'companyId'` });
      await db.delete(crmEntityChanges);
      await db
        .update(crmConnections)
        .set({ mirrorCursor: crm.cursor })
        .where(eq(crmConnections.id, connection.id));
      expect(await page()).toEqual({ people: [], deals: [], matched: [] });

      await poll();
      expect(await page()).toEqual(linked);
      // Earshot has only started to read the link: nothing changed in the CRM.
      expect(await db.select().from(crmEntityChanges)).toEqual([]);

      // The next check reads only what changed since, and writes nothing.
      const before = await db.select().from(crmEntities);
      await poll();
      expect(await db.select().from(crmEntities)).toEqual(before);
      expect(await db.select().from(crmEntityChanges)).toEqual([]);
    } finally {
      await db.$client.close();
    }
  },
  90_000,
);
