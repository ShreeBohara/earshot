import { putCredential, schema, withTenant } from "@earshot/db";
import {
  type FetchLike,
  generateMasterKey,
  loadVaultMasterKey,
  PROVIDER_KEY_HEADER,
} from "@earshot/keys/server";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeAll, beforeEach, expect, it, type Mock, vi } from "vitest";
import type { MagicLinkMessage } from "@/lib/auth/email";
import type { Auth } from "@/lib/auth/server";
import { loadViewer, type Viewer } from "@/lib/auth/viewer-core";
import type { KeyRouteDeps } from "@/lib/keys/routes";
import {
  cloneDb,
  memoryLogger,
  migratedTemplate,
  signInByMagicLink,
  type TestDb,
  testAuth,
  withCookie,
} from "./support/harness";
import {
  consoleOutput,
  dumpEverything,
  echoingProvider,
  expectNoTrace,
  responseText,
  spyOnConsole,
} from "./support/leaks";

// The routes run for real, behind the real withViewer: only the request scope (cookies, headers)
// and the per-request wiring (getAuth, getDb, and the key routes' database, environment, logger,
// provider fetch, and clock) are swapped for the test's own.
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
vi.mock("@/lib/keys/deps", () => ({ keyRouteDeps: async () => scope.deps }));

const validateRoute = await import("@/app/api/keys/validate/route");
const vaultRoute = await import("@/app/api/vault/credentials/route");

const { credentials } = schema;

// Canaries. If any eight characters in a row of one surface anywhere a test can see, it leaked.
// The first is shaped like an OpenAI key, which the log redactor's patterns also catch. The
// second matches no pattern (Deepgram keys are 40 hex characters), so only the code's own care
// keeps it out of sight.
const KEY = "sk-proj-ROUTEScanaryQz7Xw2Lp9Rt4Mn8Bv6CxKs5Hg";
const PLAIN_KEY = "dgcafe5f3e9a7c1b4d8e2f6a0c3b5d7e9f1a2c4b6";
const SECOND_KEY = "sk-ant-api03-SECONDrouteCanaryHw3Jy1Uz7Io9Pq2";
const KEYS = [KEY, PLAIN_KEY, SECOND_KEY];

const ORIGIN = "http://localhost:3000";

let template: PGlite;
let db: TestDb;
let auth: Auth;
let outbox: MagicLinkMessage[];
let log: ReturnType<typeof memoryLogger>;
let consoleSpies: Mock[];
let _provider: Mock<FetchLike>;
let masterKey: string;
let deps: KeyRouteDeps;
/** Every response a test received, as text, for the leak checks. */
let seen: string[];

beforeAll(async () => {
  template = await migratedTemplate();
  masterKey = generateMasterKey();
});

beforeEach(async () => {
  db = await cloneDb(template);
  outbox = [];
  log = memoryLogger();
  auth = testAuth({ db, outbox, log });
  consoleSpies = spyOnConsole();
  _provider = echoingProvider(200);
  seen = [];
  deps = {
    db,
    log,
  };
  Object.assign(scope, { cookie: "", auth, db, deps });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.$client.close();
});

/** Signs a user in for real and makes them the requests' viewer. */
async function signIn(email: string): Promise<Viewer> {
  const { cookie } = await signInByMagicLink(auth, outbox, email);
  scope.cookie = cookie;
  const viewer = await loadViewer({ auth, db, headers: withCookie(cookie) });
  if (!viewer) throw new Error("sign-in produced no viewer");
  return viewer;
}

type RequestOptions = {
  key?: string | null;
  body?: unknown;
  headers?: Record<string, string>;
  url?: string;
};

function request(method: string, path: string, options: RequestOptions = {}): Request {
  const headers = new Headers({ "content-type": "application/json", ...options.headers });
  if (options.key) headers.set(PROVIDER_KEY_HEADER, options.key);
  return new Request(options.url ?? `${ORIGIN}${path}`, {
    method,
    headers,
    ...(options.body === undefined
      ? {}
      : { body: typeof options.body === "string" ? options.body : JSON.stringify(options.body) }),
  });
}

/** Calls a route and records what came back. Every response must be no-store. */
async function call(
  handler: (request: Request, context: unknown) => Promise<Response>,
  req: Request,
): Promise<{ status: number; body: Record<string, unknown>; response: Response }> {
  const response = await handler(req, undefined);
  seen.push(await responseText(response));
  expect(response.headers.get("cache-control"), "every response is no-store").toBe("no-store");
  return { status: response.status, body: await response.json(), response };
}

const validate = (options: RequestOptions = {}) =>
  call(
    validateRoute.POST,
    request("POST", "/api/keys/validate", {
      key: KEY,
      body: { provider: "openai" },
      ...options,
    }),
  );
const list = (options: RequestOptions = {}) =>
  call(vaultRoute.GET, request("GET", "/api/vault/credentials", options));
const store = (options: RequestOptions = {}) =>
  call(
    vaultRoute.PUT,
    request("PUT", "/api/vault/credentials", {
      key: KEY,
      body: { provider: "openai", label: "work" },
      ...options,
    }),
  );
const remove = (options: RequestOptions = {}) =>
  call(
    vaultRoute.DELETE,
    request("DELETE", "/api/vault/credentials", {
      body: { provider: "openai", label: "work" },
      ...options,
    }),
  );

/** Everything observable outside the database: responses, log lines, console calls. */
const observed = () => [...seen, ...log.lines, consoleOutput(consoleSpies)].join("\n");

/** Fails if any fragment of any canary reached a response, the log, the console, or a table. */
async function expectKeysNowhere(secrets: readonly string[] = KEYS) {
  expectNoTrace(observed(), secrets, "a response, the log, or the console");
  expectNoTrace(await dumpEverything(db.$client), secrets, "the database");
}

async function credentialRows() {
  return db.select().from(credentials).orderBy(credentials.id);
}

it("retires both credential submission routes without reading, storing, logging or forwarding the key", async () => {
  for (const signedIn of [false, true]) {
    if (signedIn) {
      await signIn("rep@example.test");
    }
    for (const run of [validate, store]) expect((await run()).status).toBe(410);
  }

  expect(await credentialRows()).toHaveLength(0);
  await expectKeysNowhere();
});
it("lists legacy metadata and removes it only from the signed-in workspace, with or without its master key", async () => {
  const owner = await signIn("owner@example.test");
  const master = await loadVaultMasterKey({ EARSHOT_VAULT_MASTER_KEY: masterKey });
  await withTenant(db, { userId: owner.user.id, workspaceId: owner.workspaceId }, (tx) =>
    putCredential(tx, master, {
      provider: "openai",
      label: "work",
      secret: KEY,
      validatedAt: new Date(),
    }),
  );
  await signIn("other@example.test");
  expect((await list()).body.credentials).toEqual([]);
  expect((await remove()).body.deleted).toBe(false);
  await signIn("owner@example.test");
  expect((await list()).body).toMatchObject({
    vaultAvailable: false,
    credentials: [{ provider: "openai", label: "work", last4: KEY.slice(-4) }],
  });
  expect((await remove()).body.deleted).toBe(true);
  expect(await credentialRows()).toHaveLength(0);
  expect(observed()).not.toContain(KEY);
});
