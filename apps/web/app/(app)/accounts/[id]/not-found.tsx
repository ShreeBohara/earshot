import Link from "next/link";
import { linkButton } from "@/components/link-button";
import { ACCOUNT_COPY } from "@/lib/accounts/copy";

/** An account the viewer's workspace doesn't hold: another workspace's, or no one's. */
export default function AccountNotFound() {
  return (
    <div className="flex flex-col items-start gap-4">
      <h1 className="font-serif text-4xl tracking-tight">Account not found</h1>
      <p className="max-w-prose text-pretty text-muted-foreground">{ACCOUNT_COPY.notFound}</p>
      <Link href="/accounts" className={linkButton({ variant: "outline" })}>
        All accounts
      </Link>
    </div>
  );
}
