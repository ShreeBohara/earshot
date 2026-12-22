import { cn } from "@earshot/ui/lib/utils";
import Link from "next/link";
import { Suspense } from "react";
import { getReviewCount } from "@/lib/inbox/count";
import { InboxNavLink } from "./inbox-nav-link";
import { MainNavMenu, type NavMenuLink } from "./main-nav-menu";
import { UserMenu } from "./user-menu";

const NAV_LINK =
  "rounded-md px-2 py-1.5 text-muted-foreground text-sm outline-none hover:bg-muted hover:text-foreground focus-visible:focus-ring";

/**
 * The pages the header shows only from some width, in the menu below it (Phase 7 WP4): Inbox and
 * Capture always fit. Home's cards still link to Accounts, Capture, and the demo.
 */
const MENU_LINKS: readonly NavMenuLink[] = [
  { href: "/home", label: "Home", shownFrom: "md" },
  { href: "/accounts", label: "Accounts", shownFrom: "sm" },
  { href: "/commitments", label: "Commitments", shownFrom: "sm" },
  { href: "/demo", label: "Replay demo", shownFrom: "md" },
];

/**
 * "Inbox" with its count, from one count query (lib/inbox/count.ts). It streams in behind the
 * header, so the query never holds up the page: until it lands, the link says "Inbox" alone.
 */
async function InboxNavCount() {
  const count = await getReviewCount();
  return <InboxNavLink count={count} renderedAt={new Date().toISOString()} />;
}

/** The signed-in header: the wordmark, the current workspace, the pages, and the account menu. */
export function AppHeader({
  workspaceName,
  name,
  email,
}: {
  workspaceName: string;
  name: string;
  email: string;
}) {
  return (
    <header className="border-b">
      <div className="mx-auto flex h-14 w-full max-w-5xl items-center gap-3 px-6">
        <Link
          href="/home"
          className="rounded-sm font-serif text-xl tracking-tight outline-none focus-visible:focus-ring"
        >
          Earshot
        </Link>
        {/* Below 640 px the links leave the workspace's name no room: screen readers still read it. */}
        <span aria-hidden="true" className="text-muted-foreground max-sm:hidden">
          /
        </span>
        <p className="min-w-0 truncate font-medium text-sm max-sm:sr-only">
          <span className="sr-only">Workspace: </span>
          {workspaceName}
        </p>
        <nav aria-label="Main" className="ms-auto flex items-center gap-1">
          {/* Each page the header has no room for at this width is in the menu at its end. */}
          <Link href="/home" className={cn(NAV_LINK, "hidden md:inline-flex")}>
            Home
          </Link>
          <Suspense fallback={<InboxNavLink count={null} renderedAt="" />}>
            <InboxNavCount />
          </Suspense>
          <Link href="/accounts" className={cn(NAV_LINK, "hidden sm:inline-flex")}>
            Accounts
          </Link>
          <Link href="/commitments" className={cn(NAV_LINK, "hidden sm:inline-flex")}>
            Commitments
          </Link>
          <Link href="/capture" className={cn(NAV_LINK, "inline-flex")}>
            Capture
          </Link>
          <Link href="/demo" className={cn(NAV_LINK, "hidden md:inline-flex")}>
            Replay demo
          </Link>
          <MainNavMenu links={MENU_LINKS} className="md:hidden" />
        </nav>
        <UserMenu name={name} email={email} />
      </div>
    </header>
  );
}
