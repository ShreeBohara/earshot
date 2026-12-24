import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every signed-in request tells the edge Worker that its workspace is in use (docs/adr/0075), behind
// the real withViewer: only the session check, the Cloudflare context, and the logger stand in.
const scope = vi.hoisted(() => ({
  viewer: null as { workspaceId: string } | null,
  context: null as unknown,
  warnings: [] as unknown[],
}));

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => {
    if (scope.context === null) throw new Error("not in a Worker");
    return scope.context;
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ has: () => true }),
  headers: async () => new Headers(),
}));
vi.mock("@/lib/auth", () => ({
  getAuth: async () => null,
  log: { warn: (...line: unknown[]) => scope.warnings.push(line) },
}));
vi.mock("@/lib/db", () => ({ getDb: async () => null }));
vi.mock("@/lib/auth/viewer-core", () => ({ loadViewer: async () => scope.viewer }));

const { withViewer } = await import("@/lib/auth/viewer");

const watchWorkspace = vi.fn();
const waitUntil = vi.fn();
let workspaces = 0;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-23T12:00:00.000Z") });
  workspaces += 1;
  scope.viewer = { workspaceId: `workspace-${workspaces}` };
  scope.context = {
    env: { DATABASE_URL: "postgres://db.test/earshot", EDGE: { watchWorkspace } },
    ctx: { waitUntil },
  };
  scope.warnings = [];
  watchWorkspace.mockReset().mockResolvedValue(undefined);
  waitUntil.mockReset();
});

afterEach(() => vi.useRealTimers());

/** A request to a signed-in route, once everything it left behind has ended. */
async function request(): Promise<number> {
  const response = await withViewer(() => new Response("ok"))(new Request("https://web.test"), {});
  await Promise.all(waitUntil.mock.calls.map(([promise]) => promise));
  return response.status;
}

describe("telling the edge that a workspace is in use", () => {
  it("happens at most every 30 seconds for each workspace", async () => {
    const first = scope.viewer?.workspaceId;
    expect(await request()).toBe(200);
    vi.advanceTimersByTime(29_999);
    await request();
    expect(watchWorkspace.mock.calls).toEqual([[first]]);
    scope.viewer = { workspaceId: `${first}-other` };
    await request();
    scope.viewer = { workspaceId: `${first}` };
    vi.advanceTimersByTime(1);
    await request();
    expect(watchWorkspace.mock.calls).toEqual([[first], [`${first}-other`], [first]]);
    expect(scope.warnings).toEqual([]);
  });

  it("never holds a request up", async () => {
    watchWorkspace.mockReturnValue(new Promise(() => {}));
    const response = await withViewer(() => new Response("ok"))(
      new Request("https://web.test"),
      {},
    );
    expect(response.status).toBe(200);
    expect(waitUntil).toHaveBeenCalledOnce();
  });

  it("happens again with the next request when the edge can't be told", async () => {
    watchWorkspace.mockRejectedValueOnce(new TypeError("https://edge.internal refused"));
    expect(await request()).toBe(200);
    expect(scope.warnings).toHaveLength(1);
    expect(JSON.stringify(scope.warnings)).not.toContain("edge.internal");
    await request();
    await request();
    expect(watchWorkspace).toHaveBeenCalledTimes(2);
  });

  it("doesn't happen for a visitor, without a database, or outside a Worker", async () => {
    const viewer = scope.viewer;
    scope.viewer = null;
    expect(await request()).toBe(401);
    scope.viewer = viewer;
    scope.context = { env: { EDGE: { watchWorkspace } }, ctx: { waitUntil } };
    expect(await request()).toBe(200);
    scope.context = null;
    expect(await request()).toBe(200);
    expect(watchWorkspace).not.toHaveBeenCalled();
  });
});
