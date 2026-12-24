import Link from "next/link";
import { linkButton } from "@/components/link-button";
import { PageMessage } from "@/components/page-message";
import { ACCOUNT_COPY } from "@/lib/accounts/copy";

/** An account the viewer's workspace doesn't hold: another workspace's, or no one's. */
export default function AccountNotFound() {
  return (
    <PageMessage
      title="Account not found"
      actions={
        <Link href="/accounts" className={linkButton({ variant: "outline" })}>
          All accounts
        </Link>
      }
    >
      {ACCOUNT_COPY.notFound}
    </PageMessage>
  );
}
