import type { Metadata } from "next";
import { AccountsList } from "@/components/accounts/accounts-list";
import { SampleHistoriesButton } from "@/components/accounts/sample-histories";
import { readAccounts } from "@/lib/accounts/read";
import { requireViewer } from "@/lib/auth/viewer";

export const metadata: Metadata = { title: "Accounts · Earshot" };

/**
 * The accounts list (Phase 7 WP3): the workspace's companies, each with its open deal and your
 * debriefs about it, read on the server in your tenant transaction and searched in the page.
 */
export default async function AccountsPage() {
  const viewer = await requireViewer("/accounts");
  const { list, crmConnected } = await readAccounts(viewer);
  return (
    <AccountsList
      list={list}
      samples={crmConnected ? null : <SampleHistoriesButton variant="default" />}
    />
  );
}
