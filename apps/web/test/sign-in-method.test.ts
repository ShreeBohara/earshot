import { schema } from "@earshot/db";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MagicLinkMessage } from "@/lib/auth/email";
import { signInMethodFor } from "@/lib/auth/sign-in-method";
import {
  cloneDb,
  migratedTemplate,
  signInByMagicLink,
  type TestDb,
  testAuth,
  withCookie,
} from "./support/harness";
import { SOCIAL_ENV, signInWithProvider } from "./support/oauth";
import { softwarePasskey } from "./support/passkey";

// How each session signed in (migration 0013, docs/adr/0033), through Better Auth's real handler
// on PGlite: the database hook reads the route of the endpoint creating the session.

const { session, user, passkey } = schema;

let template: PGlite;
let db: TestDb;

beforeAll(async () => {
  template = await migratedTemplate();
});

beforeEach(async () => {
  db = await cloneDb(template);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await db.$client.close();
});

async function methodsOf(userId: string) {
  const rows = await db
    .select({ method: session.signInMethod })
    .from(session)
    .where(eq(session.userId, userId));
  return rows.map((row) => row.method);
}

describe("signInMethodFor", () => {
  it("maps each sign-in route, and anything else to unknown", () => {
    expect(signInMethodFor({ path: "/magic-link/verify" })).toBe("magic_link");
    expect(signInMethodFor({ path: "/passkey/verify-authentication" })).toBe("passkey");
    expect(signInMethodFor({ path: "/callback/:id", params: { id: "github" } })).toBe("github");
    expect(signInMethodFor({ path: "/callback/:id", params: { id: "google" } })).toBe("google");
    expect(signInMethodFor({ path: "/sign-in/social", body: { provider: "google" } })).toBe(
      "google",
    );
    expect(signInMethodFor({ path: "/callback/:id", params: { id: "gitlab" } })).toBe("unknown");
    expect(signInMethodFor({ path: "/callback/:id" })).toBe("unknown");
    expect(signInMethodFor({ path: "/change-password" })).toBe("unknown");
    expect(signInMethodFor({ path: "/callback/github" })).toBe("unknown"); // a request path, not a route
    expect(signInMethodFor(null)).toBe("unknown");
    expect(signInMethodFor(undefined)).toBe("unknown");
  });
});

// Better Auth's real handler over PGlite; CI runs it far slower than a laptop does.
describe("the sign-in method on each session", { timeout: 120_000 }, () => {
  it("is magic_link after opening a magic link, and getSession returns it", async () => {
    const outbox: MagicLinkMessage[] = [];
    const auth = testAuth({ db, outbox });
    const { cookie } = await signInByMagicLink(auth, outbox, "ana@acme.example");
    const [ana] = await db.select().from(user).where(eq(user.email, "ana@acme.example"));

    expect(await methodsOf(ana?.id ?? "")).toEqual(["magic_link"]);
    const current = await auth.api.getSession({ headers: withCookie(cookie) });
    expect(current?.session).toMatchObject({ signInMethod: "magic_link" });
  });

  it("is passkey after a passkey assertion", async () => {
    const auth = testAuth({ db });
    await db.insert(user).values({ id: "u-pk", name: "Pat Key", email: "pat@acme.example" });
    const laptop = softwarePasskey();
    await db.insert(passkey).values(laptop.row("u-pk"));

    const verified = await laptop.signIn(auth, "u-pk");
    expect(verified.status, await verified.clone().text()).toBe(200);
    expect(await methodsOf("u-pk")).toEqual(["passkey"]);
  });

  it.each(["github", "google"] as const)(
    "is %s after that provider's OAuth callback (stubbed: no network)",
    async (provider) => {
      const auth = testAuth({ db, env: SOCIAL_ENV });
      const callback = await signInWithProvider(auth, provider, {
        email: "ana@acme.example",
        verified: true,
      });
      expect(callback.status, await callback.clone().text()).toBe(302);
      const [ana] = await db.select().from(user).where(eq(user.email, "ana@acme.example"));
      expect(await methodsOf(ana?.id ?? "")).toEqual([provider]);
    },
  );

  it("is unknown for a session row written without it, and nothing else is allowed", async () => {
    await db.insert(user).values({ id: "u-old", name: "Old", email: "old@acme.example" });
    await db.insert(session).values({
      id: "s-old",
      token: "token-for-a-session-from-before-0013",
      userId: "u-old",
      expiresAt: new Date("2027-01-01T00:00:00Z"),
      updatedAt: new Date(),
    });
    expect(await methodsOf("u-old")).toEqual(["unknown"]);
    await expect(
      db
        .update(session)
        .set({ signInMethod: "password" as "unknown" })
        .where(eq(session.id, "s-old")),
    ).rejects.toThrow();
  });
});
