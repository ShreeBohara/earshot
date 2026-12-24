import Link from "next/link";
import { redirect } from "next/navigation";
import { linkButton } from "@/components/link-button";
import { Mark } from "@/components/wordmark";
import { HOME_PATH } from "@/lib/auth/redirects";
import { getViewer } from "@/lib/auth/viewer";

const REPO = "https://github.com/ShreeBohara/earshot";

const STEPS = [
  { title: "Talk it through", body: "Debrief out loud after a call, in your own words." },
  { title: "Check the evidence", body: "Every proposed field points to the words behind it." },
  { title: "Sync what you approve", body: "Nothing reaches your CRM until you say so." },
] as const;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Signed-out visitors get the landing page; signed-in ones go to their workspace. */
export default async function LandingPage({ searchParams }: { searchParams: SearchParams }) {
  if (await getViewer()) redirect(HOME_PATH);
  const { deleted, keys } = await searchParams;

  return (
    <main
      id="main"
      className="mx-auto flex min-h-svh max-w-2xl flex-col justify-center gap-12 px-6 py-16"
    >
      {deleted === "1" && (
        <p role="status" className="plate px-5 py-4">
          Your account and everything in your workspace were deleted.
          {keys === "left" &&
            " Any AI keys you saved in this browser couldn’t be removed. To remove them, clear this site’s data in your browser’s settings."}
        </p>
      )}

      <header className="flex flex-col gap-4">
        <h1 className="headline flex items-center gap-4 text-7xl sm:text-8xl">
          <Mark /> Earshot
        </h1>
        <p className="max-w-prose text-pretty text-xl">
          The open-source, verifiable voice layer for your CRM. Say it once, check it in seconds,
          sync it with proof. You bring your own AI keys.
        </p>
      </header>

      <ol className="plate grid gap-6 p-6 sm:grid-cols-3">
        {STEPS.map((step) => (
          <li key={step.title} className="flex flex-col gap-1.5">
            <span className="headline text-2xl">{step.title}</span>
            <span className="text-pretty text-muted-foreground text-sm">{step.body}</span>
          </li>
        ))}
      </ol>

      <div className="flex flex-wrap gap-2">
        <Link href="/sign-in" className={linkButton({ size: "lg" })}>
          Sign in
        </Link>
        <Link href="/demo" className={linkButton({ variant: "outline", size: "lg" })}>
          Try the replay demo
        </Link>
        <a href={REPO} className={linkButton({ variant: "ghost", size: "lg" })}>
          Source on GitHub
        </a>
      </div>
    </main>
  );
}
