// Provision an API key for a fresh, local Twenty v2.63.0 fixture.
import { randomUUID } from "node:crypto";

const WORKSPACE = "Earshot conformance fixture";

export function loopbackOrigin(value: string): string {
  const url = new URL(value);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    value !== url.origin
  ) {
    throw new Error("Twenty conformance requires an explicit http://127.0.0.1:PORT origin");
  }
  return url.origin;
}

function readField(data: unknown, path: readonly string[]): unknown {
  let current = data;
  for (const field of path) {
    if (typeof current !== "object" || current === null || !Object.hasOwn(current, field)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[field];
  }
  return current;
}

function requiredText(data: unknown, operation: string, ...path: string[]): string {
  const value = readField(data, path);
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Twenty bootstrap received incomplete data for ${operation}`);
  }
  return value;
}

export async function bootstrapTwenty(base: string, request = fetch): Promise<string> {
  const origin = loopbackOrigin(base);
  async function graphql(
    operation: string,
    query: string,
    variables: Record<string, unknown>,
    token?: string,
  ): Promise<unknown> {
    const headers = new Headers({ "content-type": "application/json" });
    if (token !== undefined) headers.set("authorization", `Bearer ${token}`);
    let response: Response;
    try {
      response = await request(`${origin}/metadata`, {
        method: "POST",
        headers,
        redirect: "error",
        // Activation creates the workspace schema and takes longer on a cold database.
        signal: AbortSignal.timeout(
          operation === "signUpInNewWorkspace" || operation === "activateWorkspace"
            ? 120_000
            : 15_000,
        ),
        body: JSON.stringify({ query, variables }),
      });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new Error(`Twenty bootstrap timed out during ${operation}`);
      }
      throw new Error(`Twenty bootstrap could not reach the local server for ${operation}`);
    }
    if (!response.ok) {
      throw new Error(`Twenty bootstrap received HTTP ${response.status} for ${operation}`);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error(`Twenty bootstrap received invalid JSON for ${operation}`);
    }
    const errors = readField(payload, ["errors"]);
    if (errors !== undefined && (!Array.isArray(errors) || errors.length > 0)) {
      throw new Error(`Twenty bootstrap received GraphQL errors for ${operation}`);
    }
    return readField(payload, ["data"]);
  }

  const signup = await graphql(
    "signUp",
    "mutation SignUp($email: String!, $password: String!) { signUp(email: $email, password: $password) { tokens { accessOrWorkspaceAgnosticToken { token } } } }",
    { email: `earshot-${randomUUID()}@example.test`, password: `Fixture-Aa4!${randomUUID()}` },
  );
  const agnostic = requiredText(
    signup,
    "signUp",
    "signUp",
    "tokens",
    "accessOrWorkspaceAgnosticToken",
    "token",
  );
  const workspace = await graphql(
    "signUpInNewWorkspace",
    "mutation NewWorkspace($input: SignUpInNewWorkspaceInput) { signUpInNewWorkspace(input: $input) { loginToken { token } } }",
    { input: { displayName: WORKSPACE } },
    agnostic,
  );
  const loginToken = requiredText(
    workspace,
    "signUpInNewWorkspace",
    "signUpInNewWorkspace",
    "loginToken",
    "token",
  );
  const auth = await graphql(
    "getAuthTokensFromLoginToken",
    "mutation AcceptLogin($loginToken: String!, $origin: String!) { getAuthTokensFromLoginToken(loginToken: $loginToken, origin: $origin) { tokens { accessOrWorkspaceAgnosticToken { token } } } }",
    { loginToken, origin },
  );
  const access = requiredText(
    auth,
    "getAuthTokensFromLoginToken",
    "getAuthTokensFromLoginToken",
    "tokens",
    "accessOrWorkspaceAgnosticToken",
    "token",
  );
  const activation = await graphql(
    "activateWorkspace",
    "mutation Activate($input: ActivateWorkspaceInput!) { activateWorkspace(data: $input) { id activationStatus } }",
    { input: { displayName: WORKSPACE } },
    access,
  );
  requiredText(activation, "activateWorkspace", "activateWorkspace", "id");

  const roleData = await graphql(
    "getRoles",
    "query GetRoles { getRoles { id label } }",
    {},
    access,
  );
  const roles = readField(roleData, ["getRoles"]);
  const admin = Array.isArray(roles)
    ? roles.find((role: unknown) => readField(role, ["label"]) === "Admin")
    : undefined;
  const roleId = requiredText(admin, "getRoles", "id");
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const key = await graphql(
    "createApiKey",
    "mutation CreateKey($input: CreateApiKeyInput!) { createApiKey(input: $input) { id } }",
    { input: { name: "earshot-conformance", expiresAt, roleId } },
    access,
  );
  const apiKeyId = requiredText(key, "createApiKey", "createApiKey", "id");
  const result = await graphql(
    "generateApiKeyToken",
    "mutation GenerateKey($apiKeyId: UUID!, $expiresAt: String!) { generateApiKeyToken(apiKeyId: $apiKeyId, expiresAt: $expiresAt) { token } }",
    { apiKeyId, expiresAt },
    access,
  );
  return requiredText(result, "generateApiKeyToken", "generateApiKeyToken", "token");
}
