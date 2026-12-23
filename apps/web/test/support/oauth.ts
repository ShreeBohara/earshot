import { createSign, generateKeyPairSync } from "node:crypto";
import { vi } from "vitest";
import type { SocialProviderId } from "@/lib/auth/config";
import type { Auth } from "@/lib/auth/server";
import { authRequest, cookiesFrom, ORIGIN } from "./harness";

// GitHub and Google without a network: their endpoints are stubbed, and Better Auth's own callback
// runs for real. Undo with vi.unstubAllGlobals().

export const SOCIAL_ENV = {
  GITHUB_CLIENT_ID: "gh-client-id",
  GITHUB_CLIENT_SECRET: "gh-client-secret",
  GOOGLE_CLIENT_ID: "google-client-id",
  GOOGLE_CLIENT_SECRET: "google-client-secret",
};

/** Who signs in at the provider, and whether the provider has verified their address. */
export type ProviderPerson = { email: string; verified: boolean };

const google = generateKeyPairSync("rsa", { modulusLength: 2048 });
const GOOGLE_KID = "google-test-key";

/** An ID token as Google issues it to this app, signed with the key the stubbed Google publishes. */
export function googleIdToken({ email, verified }: ProviderPerson): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = `${encode({ alg: "RS256", kid: GOOGLE_KID, typ: "JWT" })}.${encode({
    iss: "https://accounts.google.com",
    aud: SOCIAL_ENV.GOOGLE_CLIENT_ID,
    sub: `google-${email}`,
    email,
    email_verified: verified,
    name: "Someone",
    iat: now,
    exp: now + 600,
  })}`;
  const signature = createSign("RSA-SHA256").update(body).sign(google.privateKey, "base64url");
  return `${body}.${signature}`;
}

/** Makes GitHub and Google answer as if `person` had just approved the sign-in there. */
export function stubProviders(person: ProviderPerson): void {
  const realFetch = globalThis.fetch;
  const answers: Record<string, () => unknown> = {
    "https://github.com/login/oauth/access_token": () => ({
      access_token: "gho_test_token",
      token_type: "bearer",
      scope: "read:user,user:email",
    }),
    "https://api.github.com/user": () => ({
      id: 4242,
      login: "someone",
      name: "Someone",
      email: person.email,
      avatar_url: null,
    }),
    "https://api.github.com/user/emails": () => [
      { email: person.email, primary: true, verified: person.verified },
    ],
    "https://oauth2.googleapis.com/token": () => ({
      access_token: "google-test-token",
      token_type: "Bearer",
      expires_in: 3600,
      scope: "openid email profile",
      id_token: googleIdToken(person),
    }),
    "https://www.googleapis.com/oauth2/v3/certs": () => ({
      keys: [
        {
          ...google.publicKey.export({ format: "jwk" }),
          kid: GOOGLE_KID,
          alg: "RS256",
          use: "sig",
        },
      ],
    }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = String(input instanceof Request ? input.url : input);
      const answer = answers[target.split("?")[0] ?? ""];
      if (answer) {
        return new Response(JSON.stringify(answer()), {
          headers: { "content-type": "application/json" },
        });
      }
      if (/^https?:/.test(target)) throw new Error(`unexpected network call to ${target}`);
      return realFetch(input, init);
    }),
  );
}

/** Signs in through a stubbed provider, from the button to the end of its callback. */
export async function signInWithProvider(
  auth: Auth,
  provider: SocialProviderId,
  person: ProviderPerson,
  origin = ORIGIN,
): Promise<Response> {
  const started = await auth.handler(
    authRequest("/sign-in/social", {
      origin,
      body: {
        provider,
        callbackURL: "/home",
        newUserCallbackURL: "/onboarding",
        errorCallbackURL: "/sign-in?next=%2Fhome",
      },
    }),
  );
  if (!started.ok) throw new Error(`sign-in/social answered ${started.status}`);
  const { url } = (await started.json()) as { url: string };
  const state = new URL(url).searchParams.get("state") ?? "";
  stubProviders(person);
  return auth.handler(
    authRequest(`/callback/${provider}?code=test-code&state=${encodeURIComponent(state)}`, {
      origin,
      cookie: cookiesFrom(started),
    }),
  );
}
