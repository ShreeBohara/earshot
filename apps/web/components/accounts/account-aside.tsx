import { StatePill } from "@earshot/ui/components/state-pill";
import { ArrowRightIcon, MailIcon } from "lucide-react";
import { useId } from "react";
import { CaptureLink } from "@/components/capture/link";
import { DueLine } from "@/components/commitments/commitment-row";
import { ACCOUNT_COPY } from "@/lib/accounts/copy";
import type { AccountPerson } from "@/lib/accounts/types";
import { ACCOUNT_COMMITMENTS_COPY, OWNER_WORDS, openCount } from "@/lib/commitments/copy";
import { isOverdue } from "@/lib/commitments/groups";
import type { AccountCommitmentsView } from "@/lib/commitments/types";

/** The account's contacts in the CRM: name, title, and the domain of their email address. */
export function AccountPeople({ people }: { people: readonly AccountPerson[] }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3" data-slot="account-people">
      <h2 id={id} className="font-medium text-base">
        {ACCOUNT_COPY.people}
      </h2>
      {people.length === 0 ? (
        <p className="text-muted-foreground text-sm">{ACCOUNT_COPY.noPeople}</p>
      ) : (
        <ul
          aria-labelledby={id}
          className="flex flex-col divide-y rounded-xl border bg-card text-card-foreground"
        >
          {people.map((person) => (
            <li key={person.id} className="flex min-w-0 flex-col gap-0.5 px-4 py-3">
              <span className="break-words font-medium text-sm">{person.name}</span>
              {person.title ? (
                <span className="break-words text-muted-foreground text-xs">{person.title}</span>
              ) : null}
              {person.emailDomain ? (
                <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
                  <MailIcon aria-hidden="true" className="size-3.5 shrink-0" />
                  <span className="sr-only">Email at </span>
                  <span className="break-all">{person.emailDomain}</span>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The most open commitments the side column lists; the ledger has the rest. */
export const ACCOUNT_COMMITMENTS_SHOWN = 5;

/**
 * The account's commitments (Phase 7 WP4, filling WP3's slot): its open ones, the rep's and the
 * customer's, overdue first, each with whose it is and when it's due; then a link to the ledger,
 * filtered to the account, for the rest and for marking them. Read with ADR 0058's records, as the
 * rest of the page is. Null `view` reads as nothing open.
 */
export function AccountCommitments({
  accountId,
  view,
}: {
  accountId: string;
  view: AccountCommitmentsView | null;
}) {
  const id = useId();
  const open = view?.open ?? [];
  const shown = open.slice(0, ACCOUNT_COMMITMENTS_SHOWN);
  const today = view?.today ?? "";
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3" data-slot="account-commitments">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id={id} className="font-medium text-base">
          {ACCOUNT_COPY.commitments}
        </h2>
        {open.length > 0 ? (
          <span className="text-muted-foreground text-xs">{openCount(open.length)}</span>
        ) : null}
      </div>
      {shown.length === 0 ? (
        <p className="text-muted-foreground text-sm">{ACCOUNT_COMMITMENTS_COPY.empty}</p>
      ) : (
        <ul
          aria-labelledby={id}
          className="flex flex-col divide-y rounded-xl border bg-card text-card-foreground"
        >
          {shown.map((commitment) => {
            const overdue = isOverdue(commitment, today);
            return (
              <li
                key={commitment.id}
                className="flex min-w-0 flex-col gap-1 px-4 py-3"
                data-commitment-id={commitment.id}
                data-overdue={overdue || undefined}
              >
                <span className="break-words font-medium text-sm">{commitment.text}</span>
                <span className="break-words text-muted-foreground text-xs">
                  <span className="sr-only">Whose: </span>
                  {OWNER_WORDS[commitment.owner]}
                  {commitment.counterpart ? ` · with ${commitment.counterpart}` : null}
                </span>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  {overdue ? (
                    <StatePill state="failed" className="h-5 px-2 text-xs">
                      Overdue
                    </StatePill>
                  ) : null}
                  <DueLine
                    dueDate={commitment.dueDate}
                    today={today}
                    overdue={overdue}
                    className="text-xs"
                  />
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <CaptureLink
        href={`/commitments?account=${encodeURIComponent(accountId)}`}
        className="inline-flex min-h-6 items-center gap-1 self-start rounded-sm text-sm underline-offset-4 outline-none hover:underline focus-visible:focus-ring"
        data-slot="account-commitments-link"
      >
        {open.length > ACCOUNT_COMMITMENTS_SHOWN
          ? `See all ${open.length} open in Commitments`
          : ACCOUNT_COMMITMENTS_COPY.seeAll}
        <ArrowRightIcon aria-hidden="true" className="size-3.5" />
      </CaptureLink>
    </section>
  );
}
