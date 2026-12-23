import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { type AuthConfig, MODE, readAuthConfig, socialProviderIds } from "@/lib/auth/config";
import { NOT_INVITED } from "@/lib/auth/invites";
import { safeNextPath } from "@/lib/auth/redirects";
import { getViewer } from "@/lib/auth/viewer";
import { NotInvited } from "./not-invited";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = {
  title: "Sign in · Earshot",
  robots: { index: false },
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Better Auth sends errors back as `?error=<code>`. Only known codes get specific wording; the
 * raw value is never shown, since anyone can put anything in a URL.
 */
function errorMessage(code: string | undefined): string | null {
  if (!code) return null;
  switch (code.toUpperCase()) {
    case "INVALID_TOKEN":
    case "EXPIRED_TOKEN":
      return "That sign-in link has expired or was already used. Send yourself a new one.";
    case "ACCESS_DENIED":
      return "Sign-in was cancelled.";
    case "ACCOUNT_NOT_LINKED":
      // Also what a sign-up with an unconfirmed address gets (lib/auth/invites.ts), so it can't say
      // whether that address has an account.
      return "We couldn't confirm that this email address is yours. Confirm it with GitHub or Google and try again, or sign in another way.";
    case "NEW_USER_SIGNUP_DISABLED":
    case "SIGNUP_DISABLED":
      return "New sign-ups are closed on this server.";
    default:
      return "Sign-in didn't work. Try again.";
  }
}

/** This server's sign-in settings, or null when they're incomplete and every attempt will fail. */
function signInConfig(env: CloudflareEnv): AuthConfig | null {
  try {
    return readAuthConfig(env, MODE);
  } catch {
    return null;
  }
}

export default async function SignInPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const next = safeNextPath(first(params.next));
  // ?reauth=1 shows the form even when signed in: sensitive actions need a recent sign-in.
  const reauth = first(params.reauth) === "1";
  const error = first(params.error);
  // Before the redirect below: someone signed in, who tried another address, should hear why
  // nothing changed.
  if (error === NOT_INVITED) return <NotInvited next={next} />;

  const viewer = await getViewer();
  if (viewer && !reauth) redirect(next);

  const { env } = getCloudflareContext();
  const config = signInConfig(env);
  const inviteOnly = config?.signUp.kind !== "open";
  const hasMailProvider = config?.email !== null;

  return (
    <main
      id="main"
      className="mx-auto flex min-h-svh w-full max-w-sm flex-col justify-center gap-8 px-6 py-16"
    >
      <header className="flex flex-col gap-3">
        <Link
          href="/"
          className="w-fit rounded-sm font-mono text-muted-foreground text-xs uppercase tracking-wider outline-none hover:text-foreground focus-visible:focus-ring"
        >
          Earshot
        </Link>
        <h1 className="font-serif text-5xl tracking-tight">
          {reauth ? "Confirm it’s you" : "Sign in"}
        </h1>
        <p className="text-pretty text-muted-foreground">
          {reauth
            ? "Deleting your account, adding a passkey, and changing your approval policy need a recent sign-in. Sign in again to continue."
            : inviteOnly
              ? "Earshot is invite-only for now. Use the email address you were invited at, or the one you signed in with before."
              : "No passwords. New here? The same sign-in link creates your account."}
        </p>
      </header>

      <SignInForm
        next={next}
        providers={socialProviderIds(env)}
        // `next dev` prints links to its terminal; a built bundle needs a provider to send them.
        emailLinks={hasMailProvider || MODE === "development"}
        initialError={errorMessage(error)}
        devMailHint={!hasMailProvider && MODE === "development"}
      />

      <p className="text-muted-foreground text-xs">
        Earshot keeps your AI keys on your device.{" "}
        <Link
          href="/demo"
          className="rounded-sm underline underline-offset-4 outline-none hover:text-foreground focus-visible:focus-ring"
        >
          Try the replay demo
        </Link>{" "}
        without an account.
      </p>
    </main>
  );
}
