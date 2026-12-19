import { MailIcon } from "lucide-react";
import { useId } from "react";
import { ACCOUNT_COPY } from "@/lib/accounts/copy";
import type { AccountPerson } from "@/lib/accounts/types";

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

/**
 * The account's commitments: a marked slot that Phase 7 WP4 fills with what you and the customer
 * promised each other, from your debriefs. Until then it says what will be here.
 */
export function AccountCommitments() {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3" data-slot="account-commitments">
      <h2 id={id} className="font-medium text-base">
        {ACCOUNT_COPY.commitments}
      </h2>
      <p className="rounded-xl border border-dashed p-4 text-muted-foreground text-sm">
        {ACCOUNT_COPY.commitmentsSlot}
      </p>
    </section>
  );
}
