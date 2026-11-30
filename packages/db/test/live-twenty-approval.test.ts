import { createProposalExtractor, runTurn } from "@earshot/agent";
import { anthropicToolUse, SCENARIO_API_KEY } from "@earshot/agent/testing";
import {
  canonicalJson,
  type ProposalCreatedV2,
  type UtteranceFinalV2,
  uuidv7,
} from "@earshot/core";
import { type CrmContext, defaultMapping, marker } from "@earshot/crm";
import {
  eventLineSha256,
  instanceId,
  runSyncJob,
  type SyncConnection,
  type SyncParams,
} from "@earshot/crm/outbox";
import {
  approvalPayload,
  liveTwentyContext,
  parkedIO,
  undoPayload,
  WorkflowEngine,
} from "@earshot/crm/testing";
import { TWENTY_ADAPTER, twentyRecordId } from "@earshot/crm/twenty";
import { defaultProjections, type EventDraft, NO_EVENTS, replay } from "@earshot/events";
import { loadAuditSigningKey } from "@earshot/keys/server";
import { buildLinkIndex } from "@earshot/understanding/link";
import { expect, test } from "vitest";
import { loopbackOrigin } from "../../crm/scripts/twenty/bootstrap";
import { exportAuditChain, verifyAuditExport } from "../src/audit-chain";
import { appendEvents, readEvents } from "../src/event-store";
import { sealSessionLog, writeSessionReviews } from "../src/reviews";
import { crmConnections, crmEntities, syncJobs } from "../src/schema";
import { postgresSyncIO } from "../src/sync-store";
import { withTenant } from "../src/tenant";
import { A, migratedDb } from "./db";
import { createTenant } from "./tenants";

const origin = process.env.EARSHOT_TWENTY_TEST_ORIGIN;
const key = process.env.EARSHOT_TWENTY_TEST_KEY;
const account = "Fable Security";
const spoken = [
  "Send the verified security summary",
  "Forward the incomplete draft",
  "Send internal pricing notes",
  "Request an unconfirmed delivery date",
] as const;
const startedAt = new Date("2026-11-25T12:00:00.000Z");
const at = (ms: number) => new Date(startedAt.getTime() + ms);

async function debrief(entityId: string) {
  const drafts: EventDraft[] = [
    {
      id: uuidv7(),
      ts: at(0).toISOString(),
      type: "session.started",
      schemaVersion: 2,
      payload: {
        mode: "debrief",
        engine: "cascaded",
        providers: { speechToText: { provider: "deepgram", model: "nova-3" } },
        startedAt: at(0).toISOString(),
        timeZone: "America/Chicago",
      },
    },
  ];
  const proposals: ProposalCreatedV2[] = [];
  const index = buildLinkIndex([{ id: entityId, name: account, kind: "company", aliases: [] }]);
  let recent: readonly string[] = [];
  for (const [turnIndex, body] of spoken.entries()) {
    const offset = (turnIndex + 1) * 1_000;
    const utterance: UtteranceFinalV2 = {
      utteranceId: uuidv7(),
      text: `For ${account}, ${body}.`,
      confidence: 0.99,
      startMs: offset,
      endMs: offset + 500,
      witness: "biased",
    };
    const canned = anthropicToolUse(
      {
        proposals: [
          {
            type: "note",
            target: { quote: account, kind: "company", company: null },
            fields: { body: { quote: body, value: body } },
          },
        ],
      },
      { input: 120, output: 60 },
    );
    const result = await runTurn({
      extractor: createProposalExtractor({
        provider: "anthropic",
        fetch: async () =>
          new Response(JSON.stringify(canned.body), {
            status: canned.status,
            headers: canned.headers,
          }),
      }),
      turnId: uuidv7(),
      utterances: [utterance],
      session: { index, focusEntityId: entityId, recent },
      callTime: startedAt.toISOString(),
      timeZone: "America/Chicago",
      apiKey: SCENARIO_API_KEY,
      signal: AbortSignal.timeout(10_000),
    });
    recent = result.recent;
    expect(result.proposals).toHaveLength(1);
    const proposal = result.proposals[0] as ProposalCreatedV2;
    expect(proposal.target).toMatchObject({ decision: "linked", entityId });
    expect(proposal.fields.body?.value).toBe(body);
    proposals.push(proposal);
    const ts = at(offset).toISOString();
    drafts.push(
      { id: uuidv7(), ts, type: "utterance.final", schemaVersion: 2, payload: utterance },
      { id: uuidv7(), ts, type: "proposal.created", schemaVersion: 2, payload: proposal },
    );
    if (result.usage) {
      drafts.push({
        id: uuidv7(),
        ts,
        type: "usage.recorded",
        schemaVersion: 1,
        payload: result.usage,
      });
    }
    drafts.push({
      id: uuidv7(),
      ts,
      type: "turn.completed",
      schemaVersion: 1,
      payload: result.completed,
    });
  }
  return { drafts, proposals };
}

if (origin === undefined && key === undefined) {
  test.skip("Twenty approval write-back via the local Docker fixture", () => {});
} else {
  if (!origin || !key)
    throw new Error("The local Twenty test requires both origin and fixture key");
  const baseUrl = loopbackOrigin(origin);
  const raw = liveTwentyContext({ url: baseUrl, key });
  const writeRequests: string[] = [];
  const crm: CrmContext = {
    ...raw,
    fetch(request, cost) {
      const url = new URL(request.url);
      if (url.origin !== baseUrl) throw new Error("Twenty write-back request left loopback");
      if (cost.kind === "write") writeRequests.push(url.pathname);
      return raw.fetch(new Request(request, { redirect: "error" }), cost);
    },
  };

  async function api(path: string, body?: Record<string, unknown>) {
    const request = new Request(new URL(path, baseUrl), {
      ...(body && {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
    const response = await crm.fetch(request, { kind: body === undefined ? "read" : "write" });
    expect(response.ok, `${request.method} ${path} returned ${response.status}`).toBe(true);
    return (await response.json()) as { data: Record<string, unknown> };
  }

  test("only an eligible approved debrief note lands in Twenty, with its company and signed audit", async () => {
    const sessionId = uuidv7();
    const id = uuidv7();
    const entityId = uuidv7();
    const [verified, schema, keyState] = await Promise.all([
      TWENTY_ADAPTER.verify(crm),
      TWENTY_ADAPTER.schema(crm),
      loadAuditSigningKey({}, { development: true }),
    ]);
    if (keyState.status !== "development") throw new Error("Expected a local audit signing key");
    const signer = keyState.signer;
    const mapping = defaultMapping(schema, TWENTY_ADAPTER.capabilities);
    const connection: SyncConnection = {
      configuredAt: at(0).toISOString(),
      id,
      provider: "twenty",
      status: "active",
      accountId: verified.accountId,
      apiBase: baseUrl,
      schema,
      mapping: {
        version: 1,
        sha256: Buffer.from(
          await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(mapping))),
        ).toString("hex"),
        mapping,
      },
    };
    const company = (await api("/rest/companies", { name: account })).data.createCompany;
    expect(company).toMatchObject({ id: expect.any(String), name: account });
    const externalId = (company as { id: string }).id;
    writeRequests.length = 0;

    const { client, db } = await migratedDb();
    try {
      await createTenant(db, A, [sessionId]);
      await db.insert(crmConnections).values({
        id,
        workspaceId: A.workspaceId,
        provider: connection.provider,
        createdAt: at(0),
        updatedAt: at(0),
        apiVersion: "v2.63.0",
        authType: "service_key",
        ciphertext: new Uint8Array(16),
        iv: new Uint8Array(12),
        wrappedDek: new Uint8Array(16),
        dekIv: new Uint8Array(12),
      });
      await db.insert(crmEntities).values({
        id: entityId,
        workspaceId: A.workspaceId,
        connectionId: id,
        kind: "company",
        externalId,
        updatedAt: at(0),
        name: account,
      });

      const fixture = await debrief(entityId);
      const [approved, rejected, reopened, unreviewed] = fixture.proposals.map(
        (proposal, turnIndex) => ({
          proposalId: proposal.proposalId,
          reviewId: uuidv7(),
          type: "note" as const,
          fields: { body: spoken[turnIndex] as string },
          target: { entityId, kind: "company" as const, name: account },
        }),
      );
      if (!approved || !rejected || !reopened || !unreviewed) throw new Error("Incomplete debrief");
      await withTenant(db, A, async (tx) => {
        await appendEvents(tx, sessionId, NO_EVENTS, fixture.drafts);
        expect(await sealSessionLog(tx, sessionId, { now: at(5_000), newId: uuidv7 })).toBe(
          "sealed",
        );
      });
      expect(await db.select().from(syncJobs)).toEqual([]);

      const syncStore = {
        connections: async (_tx: unknown, connectionId: string) =>
          connectionId === id ? connection : null,
      };
      const reviewedAt = at(6_000);
      const outcome = await withTenant(db, A, (tx) =>
        writeSessionReviews(
          tx,
          sessionId,
          {
            reviews: [
              approvalPayload(approved, A.userId, reviewedAt, { surface: "inbox" }),
              approvalPayload({ ...rejected, decision: "rejected" }, A.userId, reviewedAt, {
                surface: "inbox",
              }),
              approvalPayload(reopened, A.userId, reviewedAt, { surface: "inbox" }),
            ],
            snoozes: [],
          },
          { signer, now: reviewedAt, newId: uuidv7, syncStore },
        ),
      );
      expect(outcome).toMatchObject({ ok: true });
      if (!outcome.ok) throw new Error("Sealed review was refused");
      expect(outcome.jobs).toHaveLength(2);
      const pending = await db.select().from(syncJobs);
      expect(pending).toHaveLength(2);
      expect(pending).toEqual(
        expect.arrayContaining(
          [approved, reopened].map(({ proposalId }) =>
            expect.objectContaining({
              proposalId,
              provider: "twenty",
              connectionId: id,
              state: "pending",
              notBefore: at(36_000),
            }),
          ),
        ),
      );

      let engine: WorkflowEngine<SyncParams>;
      const io = postgresSyncIO({
        db: () => db,
        signer: async () => signer,
        now: () => engine.now(),
        newId: uuidv7,
        adapters: { twenty: TWENTY_ADAPTER },
        ...syncStore,
        connect: (planned) => {
          expect(planned.id).toBe(id);
          return {
            ...crm,
            connection: { id, accountId: planned.accountId, apiBase: planned.apiBase },
          };
        },
      });
      const parked = parkedIO(io, () => engine.park());
      engine = new WorkflowEngine((params, step) => runSyncJob(params, step, parked), {
        seed: 1,
        start: reviewedAt,
      });
      for (const job of outcome.jobs) engine.create(instanceId(job), job);
      await engine.runUntilIdle({ until: at(15_999).getTime() });
      expect(writeRequests).toEqual([]);

      const undoneAt = at(16_000);
      const undone = await withTenant(db, A, (tx) =>
        writeSessionReviews(
          tx,
          sessionId,
          {
            reviews: [
              undoPayload(
                reopened.proposalId,
                reopened.reviewId,
                uuidv7(),
                A.userId,
                undoneAt,
                reopened.fields,
              ),
            ],
            snoozes: [],
          },
          { signer, now: undoneAt, newId: uuidv7 },
        ),
      );
      expect(undone).toMatchObject({ ok: true, jobs: [] });
      await engine.runUntilIdle({ until: at(35_999).getTime() });
      expect(writeRequests).toEqual([]);
      await engine.runUntilIdle();
      expect(engine.now().getTime()).toBeGreaterThanOrEqual(at(36_000).getTime());

      const done = await db.select().from(syncJobs);
      expect(done).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ proposalId: approved.proposalId, state: "synced" }),
          expect.objectContaining({
            proposalId: reopened.proposalId,
            state: "canceled",
            lastError: "not_latest",
          }),
        ]),
      );
      expect(writeRequests).toEqual(["/rest/notes", "/rest/noteTargets"]);

      const listed = (await api("/rest/notes?limit=200")).data.notes as {
        id: string;
        title: string;
        bodyV2: { markdown: string };
      }[];
      const row = done.find((job) => job.proposalId === approved.proposalId);
      if (!row) throw new Error("No synced approval job");
      const expectedMarker = await marker(row.idempotencyKey, 0);
      const noteId = twentyRecordId(expectedMarker);
      const ours = listed.filter((note) => spoken.some((title) => note.title === title));
      expect(ours).toEqual([
        expect.objectContaining({
          id: noteId,
          title: approved.fields.body,
          bodyV2: expect.objectContaining({
            markdown: `${approved.fields.body}\n\nvia Earshot · ref ${expectedMarker}`,
          }),
        }),
      ]);
      const targetFilter = encodeURIComponent(`noteId[eq]:${noteId}`);
      const links = (await api(`/rest/noteTargets?filter=${targetFilter}`)).data.noteTargets;
      expect(links).toEqual([expect.objectContaining({ noteId, targetCompanyId: externalId })]);

      const { log, chain } = await withTenant(db, A, async (tx) => ({
        log: await readEvents(tx, sessionId),
        chain: await exportAuditChain(tx),
      }));
      const synced = log.filter((event) => event.type === "proposal.synced");
      expect(synced).toHaveLength(1);
      const syncedEvent = synced[0];
      if (!syncedEvent) throw new Error("No synced event");
      expect(syncedEvent.payload).toMatchObject({
        proposalId: approved.proposalId,
        reviewId: approved.reviewId,
        jobId: row.id,
        provider: "twenty",
        records: [{ write: 0, op: "created", ref: { object: "note", id: noteId } }],
        associations: 1,
      });
      const { proposals: folded } = replay(log, defaultProjections);
      expect(folded.map(({ proposalId, status }) => ({ proposalId, status }))).toEqual([
        { proposalId: approved.proposalId, status: "synced" },
        { proposalId: rejected.proposalId, status: "rejected" },
        { proposalId: reopened.proposalId, status: "proposed" },
        { proposalId: unreviewed.proposalId, status: "proposed" },
      ]);
      const outcomes = chain.entries.filter((entry) => entry.action === "proposal.synced");
      expect(outcomes).toEqual([
        expect.objectContaining({
          subjectId: approved.proposalId,
          detail: expect.objectContaining({
            provider: "twenty",
            eventId: syncedEvent.id,
            eventSha256: await eventLineSha256(syncedEvent),
            connectionId: id,
            records: [expect.objectContaining({ object: "note", id: noteId })],
          }),
        }),
      ]);
      expect(
        chain.checkpoints.some((checkpoint) => checkpoint.entryHash === outcomes[0]?.entryHash),
      ).toBe(true);
      const verifiedChain = await verifyAuditExport(
        {
          format: "earshot.account-export",
          audit: { form: 1, keys: [signer.publicKey] },
          workspaces: [
            {
              id: A.workspaceId,
              tables: { audit_log: chain.entries, audit_checkpoints: chain.checkpoints },
            },
          ],
        },
        { allowDevelopmentKey: true },
      );
      expect(verifiedChain).toMatchObject({ ok: true, problems: [] });
    } finally {
      await client.close();
    }
  }, 60_000);
}
