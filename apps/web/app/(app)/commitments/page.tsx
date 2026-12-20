import type { Metadata } from "next";
import { LedgerView } from "@/components/commitments/ledger-view";
import { requireViewer } from "@/lib/auth/viewer";
import { tabFrom } from "@/lib/commitments/groups";
import { readLedger } from "@/lib/commitments/read";

export const metadata: Metadata = { title: "Commitments · Earshot" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** A query parameter's one value. */
function one(value: string | string[] | undefined): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * The commitment ledger (Phase 7 WP4, docs/adr/0059): what the rep and their customers promised,
 * from the debriefs the rep reviewed, read on the server in the rep's tenant transaction and
 * grouped by the rep's own day. `?account=<id>` narrows it to an account (ADR 0058's records), and
 * `?tab=theirs` or `?tab=all` opens that tab.
 */
export default async function CommitmentsPage({ searchParams }: { searchParams: SearchParams }) {
  const { account, tab } = await searchParams;
  const path = account
    ? `/commitments?account=${encodeURIComponent(one(account) ?? "")}`
    : "/commitments";
  const viewer = await requireViewer(path);
  const ledger = await readLedger(viewer, one(account));
  return (
    <LedgerView key={ledger.account?.id ?? "all"} ledger={ledger} initialTab={tabFrom(one(tab))} />
  );
}
