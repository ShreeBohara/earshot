import { expect, test } from "vitest";
import { bootstrapTwenty, loopbackOrigin } from "../scripts/twenty/bootstrap";

const ORIGIN = "http://127.0.0.1:39172";

const responses = [
  { signUp: { tokens: { accessOrWorkspaceAgnosticToken: { token: "fixture-signup" } } } },
  { signUpInNewWorkspace: { loginToken: { token: "fixture-login" } } },
  {
    getAuthTokensFromLoginToken: {
      tokens: { accessOrWorkspaceAgnosticToken: { token: "fixture-access" } },
    },
  },
  { activateWorkspace: { id: "workspace", activationStatus: "ACTIVE" } },
  {
    getRoles: [
      { id: "fixture-reader", label: "Member" },
      { id: "fixture-admin", label: "Admin" },
    ],
  },
  { createApiKey: { id: "fixture-key-id" } },
  { generateApiKeyToken: { token: "fixture-key" } },
];

test("bootstraps one disposable workspace and uses scoped intermediate tokens", async () => {
  const calls: { headers: Headers; body: Record<string, unknown> }[] = [];
  const key = await bootstrapTwenty(ORIGIN, async (url, options) => {
    expect(url).toBe(`${ORIGIN}/metadata`);
    expect(options?.redirect).toBe("error");
    const body = JSON.parse(String(options?.body));
    calls.push({ headers: new Headers(options?.headers), body });
    return Response.json({ data: responses[calls.length - 1] });
  });
  expect(key).toBe("fixture-key");
  expect(calls.map(({ headers }) => headers.get("authorization"))).toEqual([
    null,
    "Bearer fixture-signup",
    null,
    "Bearer fixture-access",
    "Bearer fixture-access",
    "Bearer fixture-access",
    "Bearer fixture-access",
  ]);
  expect(calls.map(({ body }) => body.query)).toEqual([
    expect.stringContaining("signUp("),
    expect.stringContaining("signUpInNewWorkspace("),
    expect.stringContaining("getAuthTokensFromLoginToken("),
    expect.stringContaining("activateWorkspace("),
    expect.stringContaining("getRoles"),
    expect.stringContaining("createApiKey("),
    expect.stringContaining("generateApiKeyToken("),
  ]);
  expect(calls[2]?.body.variables).toEqual({ loginToken: "fixture-login", origin: ORIGIN });
  expect(calls[5]?.body.variables).toMatchObject({ input: { roleId: "fixture-admin" } });
  expect(calls[6]?.body.variables).toMatchObject({ apiKeyId: "fixture-key-id" });
});

test.each([
  "https://127.0.0.1:39172",
  "http://localhost:39172",
  "http://example.test:39172",
  "http://user:secret@127.0.0.1:39172",
  "http://127.0.0.1:39172/metadata",
  "http://127.0.0.1:39172?remote=example.test",
  "http://127.0.0.1",
])("refuses a URL outside the fixture origin: %s", async (url) => {
  expect(() => loopbackOrigin(url)).toThrow("conformance requires");
  let called = false;
  await expect(
    bootstrapTwenty(url, async () => {
      called = true;
      return Response.json({});
    }),
  ).rejects.toThrow("conformance requires");
  expect(called).toBe(false);
});

test.each([
  [
    Response.json({ errors: [{ message: "opaque-token-that-must-stay-private" }] }),
    "received GraphQL errors",
  ],
  [Response.json({ data: {} }), "received incomplete data"],
  [new Response("opaque-token-that-must-stay-private"), "received invalid JSON"],
  [new Response("opaque-token-that-must-stay-private", { status: 401 }), "received HTTP 401"],
])("stops on a malformed or rejected first response", async (response, message) => {
  let calls = 0;
  const promise = bootstrapTwenty(ORIGIN, async () => {
    calls++;
    return response.clone();
  });
  await expect(promise).rejects.toThrow(`Twenty bootstrap ${message} for signUp`);
  expect(calls).toBe(1);
});
