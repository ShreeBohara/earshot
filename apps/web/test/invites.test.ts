import { schema } from "@earshot/db";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type AuthEnv, type Mode, readAuthConfig, secretValues } from "@/lib/auth/config";
import type { MagicLinkMessage } from "@/lib/auth/email";
import type { Auth } from "@/lib/auth/server";
import {
  authRequest,
  cloneDb,
  cookiesFrom,
  memoryLogger,
  migratedTemplate,
  TEST_SECRET,
  type TestDb,
  testAuth,
} from "./support/harness";
import { googleIdToken, SOCIAL_ENV, signInWithProvider, stubProviders } from "./support/oauth";
import { softwarePasskey } from "./support/passkey";

// Who may create an account on a hosted Earshot (docs/adr/0072), through Better Auth's real handler
// on PGlite, configured as a hosted build is: production, on a public https address.

const { account, passkey, session, user, verification, workspaces } = schema;

const HOSTED = "https://earshot.example";
const INVITED = "ana@acme.example";
const STRANGER = "mallory@elsewhere.example";

let template: PGlite;
let db: TestDb;
let outbox: MagicLinkMessage[];
let log: ReturnType<typeof memoryLogger>;

beforeAll(async () => {
  template = await migratedTemplate();
});

beforeEach(async () => {
  db = await cloneDb(template);
  outbox = [];
  log = memoryLogger();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await db.$client.close();
});

/** Better Auth as a hosted build runs it, with every sign-in method on. */
function hostedAuth(invited: string | undefined): Auth {
  return testAuth({
    db,
    mode: "production",
    env: { BETTER_AUTH_URL: HOSTED, ...SOCIAL_ENV, EARSHOT_INVITED_EMAILS: invited },
    outbox,
    log,
  });
}

function requestLink(auth: Auth, email: string): Promise<Response> {
  return auth.handler(
    authRequest("/sign-in/magic-link", {
      origin: HOSTED,
      body: {
        email,
        callbackURL: "/home",
        newUserCallbackURL: "/onboarding",
        errorCallbackURL: "/sign-in?next=%2Fhome",
      },
    }),
  );
}

/** Asks for a magic link, then opens the one that was sent. */
async function signInByLink(auth: Auth, email: string): Promise<Response> {
  const sent = await requestLink(auth, email);
  if (!sent.ok) throw new Error(`sign-in/magic-link answered ${sent.status}`);
  return auth.handler(new Request(outbox.at(-1)?.url ?? "", { headers: { origin: HOSTED } }));
}

function signInWithIdToken(auth: Auth, email: string): Promise<Response> {
  const person = { email, verified: true };
  stubProviders(person);
  return auth.handler(
    authRequest("/sign-in/social", {
      origin: HOSTED,
      body: { provider: "google", idToken: { token: googleIdToken(person) } },
    }),
  );
}

async function stored() {
  const total = async (table: Parameters<typeof db.$count>[0]) => db.$count(table);
  return {
    users: await total(user),
    accounts: await total(account),
    sessions: await total(session),
    workspaces: await total(workspaces),
  };
}
const NOTHING = { users: 0, accounts: 0, sessions: 0, workspaces: 0 };

/** Where a browser lands, without the library's own `error_description`, which no page shows. */
function landsOn(response: Response): string {
  expect(response.status).toBe(302);
  const url = new URL(response.headers.get("location") ?? "", HOSTED);
  url.searchParams.delete("error_description");
  return `${url.origin}${url.pathname}${url.search}`;
}

const hosted = (env: AuthEnv, mode: Mode = "production") =>
  readAuthConfig({ BETTER_AUTH_SECRET: TEST_SECRET, BETTER_AUTH_URL: HOSTED, ...env }, mode).signUp;

describe("who may create an account", () => {
  const LOCALHOST = "http://localhost:8787";
  const nobody = { kind: "invited", emails: new Set(), ignored: 0 };

  it.each<[string, AuthEnv, Mode, unknown]>([
    ["next dev", {}, "development", { kind: "open" }],
    [
      "next dev with the template's label",
      { DEPLOY_ENV: "development" },
      "development",
      { kind: "open" },
    ],
    [
      "a built bundle on localhost",
      { BETTER_AUTH_URL: LOCALHOST, DEPLOY_ENV: "development" },
      "production",
      { kind: "open" },
    ],
    ["production, with no list", { DEPLOY_ENV: "production" }, "production", nobody],
    ["a PR preview, with no list", { DEPLOY_ENV: "pr-12" }, "production", nobody],
    [
      "a by-hand deploy of the template on a public address, with no list",
      { DEPLOY_ENV: "development" },
      "production",
      nobody,
    ],
    ["no label at all on a public address", {}, "production", nobody],
    [
      "a hosted Worker told that it's on localhost",
      { BETTER_AUTH_URL: LOCALHOST, DEPLOY_ENV: "production" },
      "production",
      nobody,
    ],
    [
      "a list of nothing but spaces",
      { DEPLOY_ENV: "production", EARSHOT_INVITED_EMAILS: "  " },
      "production",
      nobody,
    ],
    ["a list with nobody on it", { EARSHOT_INVITED_EMAILS: " ,;\n " }, "production", nobody],
    [
      "a star, which is how someone running their own copy lets anyone in",
      { DEPLOY_ENV: "production", EARSHOT_INVITED_EMAILS: " * " },
      "production",
      { kind: "open" },
    ],
    [
      "a list, even under next dev",
      { EARSHOT_INVITED_EMAILS: INVITED },
      "development",
      { kind: "invited", emails: new Set([INVITED]), ignored: 0 },
    ],
  ])("%s", (_name, env, mode, policy) => {
    expect(hosted(env, mode)).toEqual(policy);
  });

  it("reads a list however it was typed, and drops what isn't an address", () => {
    expect(
      hosted({
        EARSHOT_INVITED_EMAILS:
          " Ana@Acme.example, bob+crm@acme.example;cy@mail.acme.example\ndee@acme.example,, " +
          "acme.example @acme.example eve@ fay@acme gil@@acme.example <hal@acme.example> *@acme.example " +
          "ivy@acme..example jo@.acme.example kit@acme.example.",
      }),
    ).toEqual({
      kind: "invited",
      emails: new Set([
        "ana@acme.example",
        "bob+crm@acme.example",
        "cy@mail.acme.example",
        "dee@acme.example",
      ]),
      ignored: 10,
    });
  });

  it("never lets a star among addresses open the door", () => {
    expect(hosted({ EARSHOT_INVITED_EMAILS: `${INVITED}, *` })).toEqual({
      kind: "invited",
      emails: new Set([INVITED]),
      ignored: 1,
    });
  });
});

// Better Auth's real handler over PGlite; CI runs it far slower than a laptop does.
describe.each([
  ["a list that doesn't name them", `${INVITED}, bob@acme.example`],
  ["no list", undefined],
])("a stranger on a hosted build with %s", { timeout: 120_000 }, (_name, list) => {
  const REFUSED = `${HOSTED}/sign-in?next=%2Fhome&error=NOT_INVITED`;

  afterEach(async () => {
    expect(await stored()).toEqual(NOTHING);
    expect(log.lines.join("\n")).toContain("sign-up refused");
    expect(log.lines.join("\n")).not.toMatch(/acme\.example|elsewhere\.example/);
  });

  it("gets no account from a magic link", async () => {
    const auth = hostedAuth(list);
    const opened = await signInByLink(auth, STRANGER);
    expect(landsOn(opened)).toBe(REFUSED);
    expect(cookiesFrom(opened)).toBe("");
  });

  it.each(["github", "google"] as const)("gets no account from %s", async (provider) => {
    const callback = await signInWithProvider(
      hostedAuth(list),
      provider,
      { email: STRANGER, verified: true },
      HOSTED,
    );
    expect(landsOn(callback)).toBe(REFUSED);
    expect(cookiesFrom(callback)).toBe("");
  });

  it("gets no account from a Google ID token", async () => {
    const response = await signInWithIdToken(hostedAuth(list), STRANGER);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "NOT_INVITED" });
    expect(cookiesFrom(response)).toBe("");
  });

  it("gets no account through the function every sign-up goes through", async () => {
    // Whatever method Better Auth adds next creates its users here too.
    const { internalAdapter } = await hostedAuth(list).$context;
    const person = { name: "", email: STRANGER, emailVerified: true };
    const key = { providerId: "github", accountId: "1" };
    await expect(internalAdapter.createUser(person, { method: "admin" })).rejects.toMatchObject({
      body: { code: "NOT_INVITED" },
    });
    await expect(internalAdapter.createOAuthUser(person, key)).rejects.toMatchObject({
      body: { code: "NOT_INVITED" },
    });
  });
});

describe("other ways in, on a hosted build", { timeout: 120_000 }, () => {
  it("a passkey nobody registered signs nobody in", async () => {
    const response = await softwarePasskey().signIn(hostedAuth(INVITED), "u-nobody", HOSTED);
    expect(response.ok).toBe(false);
    expect(await stored()).toEqual(NOTHING);
  });

  it("there are no passwords to sign up with", async () => {
    const response = await hostedAuth(INVITED).handler(
      authRequest("/sign-up/email", {
        origin: HOSTED,
        body: { email: INVITED, password: "a long enough password", name: "Ana" },
      }),
    );
    expect(response.ok).toBe(false);
    expect(await stored()).toEqual(NOTHING);
  });

  it("a failed sign-in that names no page still lands on Earshot's own", async () => {
    const auth = hostedAuth(INVITED);
    const noState = await auth.handler(authRequest("/callback/github?code=x", { origin: HOSTED }));
    expect(landsOn(noState)).toBe(`${HOSTED}/sign-in?error=state_not_found`);
    const direct = await auth.handler(authRequest("/error?error=anything", { origin: HOSTED }));
    expect(landsOn(direct)).toBe(`${HOSTED}/sign-in?error=anything`);
  });
});

describe("an address the provider hasn't verified", { timeout: 120_000 }, () => {
  it.each(["github", "google"] as const)(
    "is never counted as invited, and %s users can't tell whether it has an account",
    async (provider) => {
      const auth = hostedAuth(`${INVITED}, bob@acme.example`);
      await signInByLink(auth, "bob@acme.example");
      const before = await stored();

      const answers: string[] = [];
      for (const email of [INVITED, "bob@acme.example", STRANGER]) {
        const callback = await signInWithProvider(
          auth,
          provider,
          { email, verified: false },
          HOSTED,
        );
        answers.push(landsOn(callback));
        expect(cookiesFrom(callback)).toBe("");
      }
      expect(new Set(answers)).toEqual(
        new Set([`${HOSTED}/sign-in?next=%2Fhome&error=account_not_linked`]),
      );
      expect(await stored()).toEqual(before);
    },
  );
});

describe("an invited person", { timeout: 120_000 }, () => {
  const LIST = " Bob@Acme.example, ANA@acme.example ";

  afterEach(async () => {
    expect(await stored()).toMatchObject({ users: 1, sessions: 1, workspaces: 1 });
    const [created] = await db.select().from(user);
    expect(created).toMatchObject({ email: INVITED, emailVerified: true });
    expect(log.lines).toEqual([]);
  });

  it("gets an account from a magic link, however they type their address", async () => {
    const opened = await signInByLink(hostedAuth(LIST), "Ana@ACME.example");
    expect(landsOn(opened)).toBe(`${HOSTED}/onboarding`);
    expect(cookiesFrom(opened)).toContain("session_token=");
  });

  it.each(["github", "google"] as const)("gets an account from %s", async (provider) => {
    const callback = await signInWithProvider(
      hostedAuth(LIST),
      provider,
      { email: "Ana@acme.example", verified: true },
      HOSTED,
    );
    expect(landsOn(callback)).toBe(`${HOSTED}/onboarding`);
    expect(cookiesFrom(callback)).toContain("session_token=");
  });

  it("gets an account from a Google ID token", async () => {
    const response = await signInWithIdToken(hostedAuth(LIST), INVITED);
    expect(response.status).toBe(200);
    expect(cookiesFrom(response)).toContain("session_token=");
  });
});

describe.each([
  ["a list that no longer names them", "bob@acme.example"],
  ["no list", undefined],
])("someone who already has an account, with %s", { timeout: 120_000 }, (_name, list) => {
  beforeEach(async () => {
    await signInByLink(hostedAuth(INVITED), INVITED);
    await db.delete(session);
    expect(await stored()).toMatchObject({ users: 1, sessions: 0, workspaces: 1 });
  });

  afterEach(async () => {
    expect(await stored()).toMatchObject({ users: 1, sessions: 1, workspaces: 1 });
    expect(log.lines).toEqual([]);
  });

  it("signs in by magic link", async () => {
    const opened = await signInByLink(hostedAuth(list), INVITED);
    expect(landsOn(opened)).toBe(`${HOSTED}/home`);
    expect(cookiesFrom(opened)).toContain("session_token=");
  });

  it.each(["github", "google"] as const)("signs in with %s", async (provider) => {
    const callback = await signInWithProvider(
      hostedAuth(list),
      provider,
      { email: INVITED, verified: true },
      HOSTED,
    );
    expect(landsOn(callback)).toBe(`${HOSTED}/home`);
    expect(cookiesFrom(callback)).toContain("session_token=");
  });

  it("signs in with a passkey", async () => {
    const [ana] = await db.select({ id: user.id }).from(user).where(eq(user.email, INVITED));
    const laptop = softwarePasskey();
    await db.insert(passkey).values(laptop.row(ana?.id ?? ""));
    const response = await laptop.signIn(hostedAuth(list), ana?.id ?? "", HOSTED);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(cookiesFrom(response)).toContain("session_token=");
  });
});

describe("asking for a magic link", { timeout: 120_000 }, () => {
  it("gets the same answer, and the same email, whoever asks", async () => {
    const auth = hostedAuth(`${INVITED}, bob@acme.example`);
    await signInByLink(auth, "bob@acme.example");
    outbox.length = 0;
    await db.delete(verification);

    const answers: unknown[] = [];
    const people = [INVITED, "bob@acme.example", STRANGER]; // invited, has an account, neither
    for (const [index, email] of people.entries()) {
      const response = await requestLink(auth, email);
      answers.push({
        status: response.status,
        headers: [...response.headers].filter(([name]) => name !== "date"),
        body: await response.text(),
        // The same work too, so the time it takes says nothing either.
        emails: outbox.length - index,
        tokens: await db.$count(verification),
      });
      await db.delete(verification);
    }
    expect(outbox.map((message) => message.email)).toEqual(people);
    expect(answers[0]).toMatchObject({ status: 200, emails: 1, tokens: 1 });
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    expect(log.lines).toEqual([]);
  });
});

describe("the log", () => {
  it("says when a list has entries that can't be addresses, without quoting any", () => {
    hostedAuth(`${INVITED}, bob at acme.example`);
    expect(log.lines).toHaveLength(1);
    expect(log.lines[0]).toContain("EARSHOT_INVITED_EMAILS has entries that aren't email");
    expect(log.lines[0]).toContain('{"ignored":3,"invited":1}');
    expect(log.lines[0]).not.toContain("acme.example");
  });

  it("redacts the list and every address on it", () => {
    const list = "Ana@Acme.example, bob@acme.example";
    const secrets = secretValues({ EARSHOT_INVITED_EMAILS: list });
    expect(secrets).toEqual([list, "ana@acme.example", "bob@acme.example"]);
    const redacting = memoryLogger(secrets);
    redacting.error("a line that should never have held them", {
      list,
      email: "bob@acme.example",
    });
    expect(redacting.lines[0]).not.toContain("acme.example");
  });
});
