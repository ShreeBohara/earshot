import Link from "next/link";
import { linkButton } from "@/components/link-button";
import { Wordmark } from "@/components/wordmark";
import { signInPath } from "@/lib/auth/redirects";

/**
 * Shown to someone who proved an email address is theirs, but it isn't on the invite list
 * (docs/adr/0072). Nothing was created for them.
 */
export function NotInvited({ next }: { next: string }) {
  return (
    <main
      id="main"
      className="mx-auto flex min-h-svh w-full max-w-sm flex-col justify-center gap-8 px-6 py-16"
    >
      <header className="flex flex-col gap-3">
        <Link href="/" className="mb-3 w-fit rounded-sm outline-none focus-visible:focus-ring">
          <Wordmark />
        </Link>
        <h1 className="headline text-5xl">Invite-only for now</h1>
        <p className="text-pretty text-muted-foreground">
          That email address isn’t on the invite list, so we didn’t create an account. If you have
          an invitation or an account at another address, sign in with that one.
        </p>
      </header>

      <div className="flex flex-col gap-2">
        <Link href="/demo" className={linkButton({ size: "lg" })}>
          Try the replay demo
        </Link>
        <Link href={signInPath(next)} className={linkButton({ variant: "outline", size: "lg" })}>
          Sign in with a different email
        </Link>
      </div>

      <p className="text-muted-foreground text-xs">
        The demo shows how Earshot works, and needs no account.
      </p>
    </main>
  );
}
