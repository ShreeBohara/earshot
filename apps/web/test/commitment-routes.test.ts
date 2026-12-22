import { randomUUID } from "node:crypto";
import { schema } from "@earshot/db";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MagicLinkMessage } from "@/lib/auth/email";
import type { Auth } from "@/lib/auth/server";
import { loadViewer, type Viewer } from "@/lib/auth/viewer-core";
import type { CommitmentRouteDeps } from "@/lib/commitments/routes";
import {
  cloneDb,
  memoryLogger,
  migratedTemplate,
  ORIGIN,
  signInByMagicLink,
  type TestDb,
  testAuth,
  withCookie,
} from "./support/harness";

// The commitment route (Phase 7 WP4, docs/adr/0059), for real, behind the real withViewer and
// withViewerTenant, on PGlite with every migration, signed in through Better Auth's real handler:
// same-origin only, the viewer's own commitments only, one audit entry per change, resends
// harmless, and fixed refusals that quote nothing.
const scope = vi.hoisted(() => ({
  cookie: "",
  auth: undefined as unknown,
  db: undefined as unknown,
  deps: undefined as unknown,
}));

vi.mock("next/headers", () => ({
  cookies: async () => {
    const pairs = new Map(
      scope.cookie
        .split("; ")
        .filter(Boolean)
        .map((pair) => pair.split("=") as [string, string]),
    );
    return { has: (name: string) => pairs.has(name) };
  },
  headers: async () => new Headers(scope.cookie ? { cookie: scope.cookie } : {}),
}));
vi.mock("@/lib/auth", () => ({ getAuth: async () => scope.auth }));
vi.mock("@/lib/db", () => ({ getDb: async () => scope.db }));
vi.mock("@/lib/commitments/deps", () => ({ commitmentRouteDeps: () => scope.deps }));

const route = await import("@/app/api/commitments/[id]/route");
const { withViewerTenant } = await import("@/lib/auth/viewer");

const { auditLog, commitments, proposals, sessions, user, workspaceMembers } = schema;

const NOW = new Date("2026-12-19T15:00:00.000Z");

let template: PGlite;
let db: TestDb;
let auth: Auth;
let outbox: MagicLinkMessage[];
let log: ReturnType<typeof memoryLogger>;

beforeAll(async () => {
  template = await migratedTemplate();
});

beforeEach(async () => {
  db = await cloneDb(template);
  outbox = [];
  log = memoryLogger();
  auth = testAuth({ db, outbox, log });
  const deps: CommitmentRouteDeps = { withViewerTenant, log, now: () => NOW };
  Object.assign(scope, { cookie: "", auth, db, deps });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.$client.close();
});

/** Signs in by magic link, through the real handler, and makes them the requests' viewer. */
async function signIn(email: string): Promise<Viewer> {
  const { cookie } = await signInByMagicLink(auth, outbox, email);
  scope.cookie = cookie;
  const viewer = await loadViewer({ auth, db, headers: withCookie(cookie) });
  if (!viewer) throw new Error("sign-in produced no viewer");
  return viewer;
}

/**
 * Files one open commitment in a new debrief of `userId`'s in `workspaceId`, as the projection
 * would (on the owner connection), and returns its id.
 */
async function filed(workspaceId: string, userId: string): Promise<string> {
  const sessionId = randomUUID();
  const proposalId = randomUUID();
  await db.insert(sessions).values({
    id: sessionId,
    workspaceId,
    userId,
    mode: "debrief",
    engine: "cascaded",
  });
  await db
    .insert(proposals)
    .values({ id: proposalId, workspaceId, sessionId, type: "commitment", fields: {} });
  const [row] = await db
    .insert(commitments)
    .values({
      workspaceId,
      sessionId,
      proposalId,
      owner: "rep",
      ownerSource: "assumed",
      text: "Send the security questionnaire",
      counterpart: "Dana Lee",
      dueDate: "2026-12-18",
      saidAt: new Date("2026-12-10T17:00:00Z"),
    })
    .returning({ id: commitments.id });
  if (!row) throw new Error("no commitment filed");
  return row.id;
}

type Result = { status: number; body: Record<string, unknown> };

async function patch(
  id: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Result> {
  const response = await route.PATCH(
    new Request(`${ORIGIN}/api/commitments/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const audited = () =>
  db
    .select({ subjectId: auditLog.subjectId, detail: auditLog.detail })
    .from(auditLog)
    .where(eq(auditLog.action, "commitment.updated"));

const rowOf = async (id: string) => {
  const [row] = await db.select().from(commitments).where(eq(commitments.id, id));
  return row;
};

describe("PATCH /api/commitments/:id", () => {
  it("marks a commitment kept, says when and who, and audits it once", async () => {
    const viewer = await signIn("rep@example.test");
    const id = await filed(viewer.workspaceId, viewer.user.id);
    const first = await patch(id, { status: "kept" });
    expect(first).toEqual({
      status: 200,
      body: {
        changed: true,
        commitment: {
          id,
          status: "kept",
          owner: "rep",
          ownerSource: "assumed",
          statusChangedAt: NOW.toISOString(),
        },
      },
    });
    expect(await rowOf(id)).toMatchObject({
      status: "kept",
      statusChangedAt: NOW,
      statusChangedBy: viewer.user.id,
    });
    expect(await audited()).toEqual([
      { subjectId: id, detail: { field: "status", from: "open", to: "kept" } },
    ]);

    // The same change again, as a retry would send it: answered, nothing written or audited.
    const again = await patch(id, { status: "kept" });
    expect(again).toMatchObject({ status: 200, body: { changed: false } });
    expect(await audited()).toHaveLength(1);

    // Undo: back to open, audited as its own change.
    expect(await patch(id, { status: "open" })).toMatchObject({
      status: 200,
      body: { changed: true, commitment: { status: "open" } },
    });
    expect((await audited()).map((entry) => entry.detail)).toEqual([
      { field: "status", from: "open", to: "kept" },
      { field: "status", from: "kept", to: "open" },
    ]);
  });

  it("sets the owner, which the rep then owns", async () => {
    const viewer = await signIn("rep@example.test");
    const id = await filed(viewer.workspaceId, viewer.user.id);
    expect(await patch(id, { owner: "prospect" })).toMatchObject({
      status: 200,
      body: { changed: true, commitment: { owner: "prospect", ownerSource: "set" } },
    });
    expect(await rowOf(id)).toMatchObject({
      owner: "prospect",
      ownerSource: "set",
      status: "open",
    });
    expect(await audited()).toEqual([
      {
        subjectId: id,
        detail: { field: "owner", from: "rep", to: "prospect", fromSource: "assumed" },
      },
    ]);
  });

  it("refuses another site's page, and writes nothing", async () => {
    const viewer = await signIn("rep@example.test");
    const id = await filed(viewer.workspaceId, viewer.user.id);
    for (const site of ["cross-site", "same-site"]) {
      expect(await patch(id, { status: "kept" }, { "sec-fetch-site": site })).toMatchObject({
        status: 403,
        body: { error: "forbidden" },
      });
    }
    expect(await rowOf(id)).toMatchObject({ status: "open" });
    expect(await audited()).toEqual([]);
  });

  it("finds only the viewer's own: not another workspace's, not another member's", async () => {
    const other = await signIn("other@example.test");
    const theirs = await filed(other.workspaceId, other.user.id);
    const viewer = await signIn("rep@example.test");
    // A second member of the viewer's workspace, with a debrief of their own.
    await db.insert(user).values({ id: "member-2", name: "Member Two", email: "m2@example.test" });
    await db
      .insert(workspaceMembers)
      .values({ workspaceId: viewer.workspaceId, userId: "member-2" });
    const colleagues = await filed(viewer.workspaceId, "member-2");
    for (const id of [theirs, colleagues, randomUUID(), "not-a-uuid"]) {
      expect(await patch(id, { status: "kept" })).toEqual({
        status: 404,
        body: { error: "not_found", message: "That commitment doesn't exist, or it isn't yours." },
      });
    }
    expect(await db.select().from(commitments).where(eq(commitments.status, "kept"))).toEqual([]);
    expect(await audited()).toEqual([]);
  });

  it("refuses bad input with a fixed message that quotes nothing", async () => {
    const viewer = await signIn("rep@example.test");
    const id = await filed(viewer.workspaceId, viewer.user.id);
    const bodies: unknown[] = [
      {},
      { status: "done-sk-ant-api03-secret" },
      { owner: "them" },
      { status: "kept", owner: "rep" },
      { status: "kept", note: "extra" },
      [],
      "not json",
    ];
    for (const body of bodies) {
      const result = await patch(id, body);
      expect(result.status).toBe(400);
      expect(result.body.error).toBe("invalid_request");
      expect(JSON.stringify(result.body)).not.toContain("secret");
    }
    expect(await rowOf(id)).toMatchObject({ status: "open", ownerSource: "assumed" });
    expect(await audited()).toEqual([]);
    expect(log.lines.join("\n")).not.toContain("sk-ant");
  });

  it("refuses a body declared over 1 KiB unread, and one that runs past it as invalid", async () => {
    const viewer = await signIn("rep@example.test");
    const id = await filed(viewer.workspaceId, viewer.user.id);
    const big = JSON.stringify({ status: "kept", padding: "x".repeat(2048) });
    expect(await patch(id, big, { "content-length": String(big.length) })).toMatchObject({
      status: 413,
      body: { error: "too_large" },
    });
    // Undeclared, the stream is read up to the cap and abandoned there.
    expect(await patch(id, big)).toMatchObject({ status: 400, body: { error: "invalid_request" } });
    expect(await rowOf(id)).toMatchObject({ status: "open" });
  });

  it("needs a sign-in", async () => {
    const viewer = await signIn("rep@example.test");
    const id = await filed(viewer.workspaceId, viewer.user.id);
    scope.cookie = "";
    expect(await patch(id, { status: "kept" })).toMatchObject({
      status: 401,
      body: { error: "unauthorized" },
    });
    expect(await rowOf(id)).toMatchObject({ status: "open" });
  });
});
