import { readFileSync } from "node:fs";
import { schema } from "@earshot/db";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type AttemptLimiter, LIMITER_PERIOD_SECONDS } from "@/lib/auth/gate";
import type { Auth } from "@/lib/auth/server";
import { consumeRateLimit } from "@/lib/auth/throttle";
import {
  authRequest,
  cookiesFrom,
  memoryLogger,
  migratedTemplate,
  signInByMagicLink,
  type TestDb,
  testAuth,
  withCookie,
} from "./support/harness";
import { SOCIAL_ENV, signInWithProvider, stubProviders } from "./support/oauth";

// What a stranger's sign-in attempts cost a hosted Earshot (docs/adr/0078), through Better Auth's
// real handler on PGlite, counting the queries.

const HOSTED = "https://earshot.example";
const GOOGLE_ONLY = {
  BETTER_AUTH_URL: HOSTED,
  GOOGLE_CLIENT_ID: SOCIAL_ENV.GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET: SOCIAL_ENV.GOOGLE_CLIENT_SECRET,
  EARSHOT_INVITED_EMAILS: "ana@acme.example",
};
const EMAIL = { RESEND_API_KEY: "re_test_key_for_vitest", EMAIL_FROM: "sign-in@mail.example" };

let template: PGlite;
let db: TestDb;
let queries: string[];
let log: ReturnType<typeof memoryLogger>;

beforeAll(async () => {
  template = await migratedTemplate();
});

beforeEach(async () => {
  queries = [];
  const client = (await template.clone()) as PGlite;
  db = drizzle({ client, schema, logger: { logQuery: (query) => queries.push(query) } });
  log = memoryLogger();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await db.$client.close();
});

/** Counts like Cloudflare's: so many a minute for each key. */
function limiter(limit = 20): AttemptLimiter & { counts: Map<string, number> } {
  const counts = new Map<string, number>();
  return {
    counts,
    async limit({ key }) {
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return { success: count <= limit };
    },
  };
}

/** Better Auth as a hosted copy runs it: counting on, Google the only way in unless `env` adds one. */
function hosted(env = {}, bound: AttemptLimiter | undefined = limiter()): Auth {
  return testAuth({
    db,
    mode: "production",
    env: { ...GOOGLE_ONLY, ...env },
    outbox: null,
    rateLimit: true,
    limiter: bound,
    log,
    fetch: async () => new Response("{}"),
  });
}

const request = (path: string, init: Parameters<typeof authRequest>[1] = {}) =>
  authRequest(path, { origin: HOSTED, ip: "203.0.113.7", ...init });

/** Something for every endpoint's validation, so that a request gets as far as a stranger's can. */
const BODY = {
  provider: "google",
  email: "mallory@elsewhere.example",
  newEmail: "mallory@elsewhere.example",
  password: "a-made-up-password",
  currentPassword: "a-made-up-password",
  newPassword: "a-made-up-password",
  name: "Mallory",
  token: "a-made-up-token",
  id: "a-made-up-id",
  providerId: "google",
  accountId: "a-made-up-id",
  callbackURL: "/home",
  redirectTo: "/home",
  response: { id: "a-made-up-id", response: {} },
};

/** Every endpoint Better Auth serves, called the way a stranger could: no session, made-up values. */
async function askedByAStranger(auth: Auth): Promise<{ path: string; status: number }[]> {
  const asked: { path: string; status: number }[] = [];
  const endpoints = Object.values(auth.api) as unknown as {
    path?: string;
    options?: { method?: string | string[] };
  }[];
  for (const { path, options } of endpoints) {
    if (!path || !options?.method) continue;
    for (const method of [options.method].flat()) {
      const before = queries.length;
      const target = path.replace(/:\w+/g, "google");
      const response = await auth.handler(
        method === "GET"
          ? request(`${target}?token=a-made-up-token&callbackURL=%2Fhome&code=1&state=1`)
          : request(target, { method, body: BODY }),
      );
      if (queries.length > before) asked.push({ path, status: response.status });
    }
  }
  return asked;
}

describe("the database, when a stranger tries every sign-in address", () => {
  it("is asked only for a passkey's challenge on a copy with Google sign-in", async () => {
    expect(await askedByAStranger(hosted())).toEqual([
      { path: "/passkey/generate-authenticate-options", status: 200 },
    ]);
  });

  it("is asked for email links too, on a copy that sends them", async () => {
    expect(await askedByAStranger(hosted(EMAIL))).toEqual([
      { path: "/sign-in/magic-link", status: 200 },
      { path: "/magic-link/verify", status: 302 },
      { path: "/passkey/generate-authenticate-options", status: 200 },
    ]);
  });

  it("stays out of a Google sign-in until Google vouches for somebody", async () => {
    const auth = hosted();
    const started = await auth.handler(
      request("/sign-in/social", { body: { provider: "google", callbackURL: "/home" } }),
    );
    expect(started.status).toBe(200);
    const { url } = (await started.json()) as { url: string };
    const state = new URL(url).searchParams.get("state") ?? "";
    const cookie = cookiesFrom(started);

    // A token that isn't Google's.
    const forged = await auth.handler(
      request("/sign-in/social", {
        body: { provider: "google", idToken: { token: "made.up.token" } },
      }),
    );
    expect(forged.status).toBe(401);

    // Google refuses the code: this one was made up too.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "invalid_grant" }, { status: 400 })),
    );
    const refused = await auth.handler(
      request(`/callback/google?code=made-up&state=${state}`, { cookie }),
    );
    expect(refused.status).toBe(302);
    expect(refused.headers.get("location")).toContain("/sign-in?error=");
    expect(queries).toEqual([]);

    vi.unstubAllGlobals();
    const person = { email: "ana@acme.example", verified: true };
    const welcomed = await signInWithProvider(auth, "google", person, HOSTED);
    expect(welcomed.headers.get("location")).toBe("/onboarding");
    expect(queries.length).toBeGreaterThan(0);
  });

  it("refuses a Google sign-in that another browser started", async () => {
    const auth = hosted();
    const started = await auth.handler(
      request("/sign-in/social", { body: { provider: "google", callbackURL: "/home" } }),
    );
    const { url } = (await started.json()) as { url: string };
    const state = new URL(url).searchParams.get("state") ?? "";
    const other = await auth.handler(request("/sign-in/social", { body: { provider: "google" } }));
    stubProviders({ email: "ana@acme.example", verified: true });

    for (const cookie of [undefined, cookiesFrom(other)]) {
      const callback = await auth.handler(
        request(`/callback/google?code=test-code&state=${state}`, cookie ? { cookie } : {}),
      );
      expect(callback.status).toBe(302);
      expect(callback.headers.get("location")).toContain("error=state_mismatch");
      expect(callback.headers.getSetCookie().join()).not.toContain("session_token");
    }
    expect(queries).toEqual([]);
  });
});

describe("counting attempts", () => {
  it("stops a visitor at Cloudflare's limit, for that address only", async () => {
    const bound = limiter(3);
    const auth = hosted({}, bound);
    const attempt = (path: string, ip = "203.0.113.7") =>
      auth.handler(request(path, { ip, body: { provider: "google" } }));

    for (let i = 0; i < 3; i++) expect((await attempt("/sign-in/social")).status).toBe(200);
    const refused = await attempt("/sign-in/social");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("x-retry-after")).toBe("60");

    expect((await attempt("/sign-in/social", "198.51.100.4")).status).toBe(200);
    expect([...bound.counts.keys()]).toEqual([
      "earshot.example|203.0.113.7|/sign-in/social",
      "earshot.example|198.51.100.4|/sign-in/social",
    ]);
    expect(queries).toEqual([]);
  });

  it("gives nobody more tries for spelling an address differently", async () => {
    const bound = limiter(3);
    const auth = hosted({}, bound);
    const statuses: number[] = [];
    for (const provider of ["google", "github", "made-up", "google", "Google"]) {
      statuses.push((await auth.handler(request(`/callback/${provider}?code=1&state=1`))).status);
    }
    expect(statuses).toEqual([302, 302, 302, 429, 429]);
    expect([...bound.counts.keys()]).toEqual(["earshot.example|203.0.113.7|/callback/:id"]);
  });

  it("tells a refused visitor to wait as long as the limiter in the Worker's settings counts", () => {
    const settings = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
    expect(settings).toMatch(
      new RegExp(`"SIGN_IN_LIMITER".*"limit": 20, "period": ${LIMITER_PERIOD_SECONDS} }`),
    );
  });

  it("forgets the counters it keeps in the database once their window has passed", async () => {
    const now = Date.now();
    const minutesAgo = (minutes: number) => now - minutes * 60_000;
    await db.insert(schema.rateLimit).values([
      { id: "old", key: "203.0.113.7|/sign-in/magic-link", count: 5, lastRequest: minutesAgo(11) },
      { id: "recent", key: "session|user:u-1", count: 2, lastRequest: minutesAgo(9) },
    ]);
    const rule = { max: 5, windowMs: 10 * 60_000 };
    await consumeRateLimit(db, "session|user:u-2", rule, now);
    const keys = await db.select({ key: schema.rateLimit.key }).from(schema.rateLimit);
    expect(keys.map(({ key }) => key).sort()).toEqual(["session|user:u-1", "session|user:u-2"]);

    queries.length = 0;
    await consumeRateLimit(db, "session|user:u-2", rule, now);
    expect(queries).toHaveLength(1); // only at the start of a window
  });

  it("still allows five links in ten minutes, which is more than Cloudflare's can count", async () => {
    const auth = hosted(EMAIL);
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const body = { email: `person${i}@acme.example` };
      statuses.push((await auth.handler(request("/sign-in/magic-link", { body }))).status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it("lets people in when the limiter itself fails, and says so in the log", async () => {
    const broken: AttemptLimiter = {
      limit: async () => {
        throw new Error("the limiter is down");
      },
    };
    const response = await hosted({}, broken).handler(
      request("/sign-in/social", { body: { provider: "google" } }),
    );
    expect(response.status).toBe(200);
    expect(log.lines.join()).toContain("this request wasn't counted");
  });
});

describe("what the pages don't use", () => {
  it("answers 404, signed in or not, and leaves it to Earshot's own code", async () => {
    const outbox: { email: string; url: string }[] = [];
    const auth = testAuth({ db, outbox });
    const { cookie } = await signInByMagicLink(auth, outbox, "ana@acme.example");

    for (const [path, body] of [
      ["/update-user", { name: "Mallory" }],
      ["/change-email", { newEmail: "mallory@elsewhere.example" }],
      ["/get-access-token", { providerId: "google" }],
      ["/list-accounts", undefined],
      ["/reset-password/a-token?callbackURL=%2Fhome", undefined],
    ] as const) {
      const response = await auth.handler(authRequest(path, { cookie, body }));
      expect(response.status, path).toBe(404);
    }
    await auth.api.updateUser({ headers: withCookie(cookie), body: { name: "Ana" } });
    const [ana] = await db.select({ name: schema.user.name }).from(schema.user);
    expect(ana?.name).toBe("Ana");
  });

  it("sends an old email link to the sign-in page on a copy that has no email", async () => {
    const response = await hosted().handler(request("/magic-link/verify?token=old"));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${HOSTED}/sign-in?error=INVALID_TOKEN`);
  });
});
