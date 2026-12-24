import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { AccountPage } from "@/components/accounts/account-page";
import { readAccount } from "@/lib/accounts/read";
import { requireViewer } from "@/lib/auth/viewer";
import { SCRIPTED_MODEL } from "@/lib/timeline/model-reader";

type Params = Promise<{ id: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** The account, read once per request for both the title and the page. */
const accountFor = cache(async (id: string) => {
  const viewer = await requireViewer(`/accounts/${encodeURIComponent(id)}`);
  return readAccount(viewer, id);
});

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  const view = await accountFor(id);
  return { title: view ? `${view.account.name} · Accounts · Earshot` : "Accounts · Earshot" };
}

/**
 * An account page (Phase 7 WP3): the company, its deal now and where each value came from, a
 * question box over its debriefs, its timeline, its people, and a slot for its commitments. A
 * company the viewer's workspace doesn't hold is "Account not found", whether it's another
 * workspace's or no one's. `?model=scripted` adds the reader's offline test double (development
 * only, for the end-to-end tests), as on /local/timeline.
 */
export default async function AccountRoute({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  const { id } = await params;
  const view = await accountFor(id);
  if (!view) notFound();
  let scripted = false;
  if (process.env.NODE_ENV === "development") {
    const { model } = await searchParams;
    scripted = model === SCRIPTED_MODEL;
  }
  return <AccountPage view={view} scripted={scripted} />;
}
