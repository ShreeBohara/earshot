"use client";

import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@earshot/ui/components/collapsible";
import { StatePill } from "@earshot/ui/components/state-pill";
import { ArrowLeftIcon, ChevronRightIcon, MicIcon } from "lucide-react";
import { useId } from "react";
import { CaptureLink as Link } from "@/components/capture/link";
import { linkButton } from "@/components/link-button";
import {
  ACCOUNT_COPY,
  fieldWords,
  historyLabel,
  provenanceAt,
  provenanceWords,
  valueWords,
} from "@/lib/accounts/copy";
import type {
  AccountDeal,
  AccountHeader as AccountHeaderData,
  DealFieldView,
  FieldChangeView,
  Provenance,
} from "@/lib/accounts/types";
import { captureWithAccount } from "@/lib/capture/accounts";
import { LocalTime } from "./local-time";

/** "from your debrief on Feb 23, 2027", "changed in the CRM on Dec 19, 2026", "from the CRM". */
export function ProvenanceWords({ provenance }: { provenance: Provenance }) {
  const at = provenanceAt(provenance);
  return (
    <>
      {provenanceWords(provenance)}
      {at ? (
        <>
          {" "}
          <LocalTime iso={at} format="day" />
        </>
      ) : null}
    </>
  );
}

/** A changed field's history, newest first, behind a compact disclosure. */
function FieldHistory({
  field,
  history,
  currency,
}: {
  field: DealFieldView["field"];
  history: readonly FieldChangeView[];
  currency: string | null;
}) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="text-muted-foreground text-xs hover:text-foreground hover:underline hover:underline-offset-4">
        <ChevronRightIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 transition-transform duration-200 group-data-[panel-open]/collapsible:rotate-90 motion-reduce:transition-none"
        />
        <span className="sr-only">{fieldWords(field)} </span>
        {historyLabel(history.length)}
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <ol className="mt-2 flex flex-col gap-2 border-s ps-3 text-xs" data-slot="field-history">
          {history.map((change) => (
            <li key={change.id} className="flex flex-col gap-0.5">
              <span className="font-medium">
                {valueWords(field, change.old, currency)} →{" "}
                {valueWords(field, change.new, currency)}
              </span>
              <span className="text-muted-foreground">
                <ProvenanceWords provenance={change.provenance} />
              </span>
            </li>
          ))}
        </ol>
      </CollapsiblePanel>
    </Collapsible>
  );
}

/** One field of the current deal: its value now, where it came from, and its changes. */
function DealFieldCard({ field, currency }: { field: DealFieldView; currency: string | null }) {
  return (
    <div
      className="flex min-w-0 flex-col gap-1 rounded-xl border bg-card p-4 text-card-foreground"
      data-slot="deal-field"
      data-field={field.field}
    >
      <dt className="text-muted-foreground text-xs">{fieldWords(field.field)}</dt>
      <dd className="break-words font-medium text-lg">
        {valueWords(field.field, field.value, currency)}
      </dd>
      <dd
        className="text-muted-foreground text-xs"
        data-slot="provenance"
        data-provenance={field.provenance.kind}
      >
        <ProvenanceWords provenance={field.provenance} />
      </dd>
      {field.history.length > 0 ? (
        <dd className="mt-1">
          <FieldHistory field={field.field} history={field.history} currency={currency} />
        </dd>
      ) : null}
    </div>
  );
}

/** The account's other deals, closed ones mostly: name, stage, amount. */
function OtherDeals({ deals }: { deals: readonly AccountDeal[] }) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-muted-foreground text-xs">{ACCOUNT_COPY.otherDeals}</h3>
      <ul className="flex flex-col gap-1 text-sm">
        {deals.map((deal) => {
          const value = (name: DealFieldView["field"]) =>
            deal.fields.find((field) => field.field === name)?.value ?? null;
          return (
            <li key={deal.id} className="flex flex-wrap gap-x-2">
              <span className="font-medium">{deal.name}</span>
              <span className="text-muted-foreground">
                {valueWords("stage", value("stage"))} ·{" "}
                {valueWords("amount", value("amount"), deal.currency)}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * The account page's header (Phase 7 WP3): the company's name, domain, industry, and city; then
 * its current deal's stage, amount, and close date now, each saying where its value came from
 * (your approved debrief, a change made in the CRM, or the CRM as Earshot read it), with a changed
 * field's history behind a disclosure.
 */
export function AccountHeader({ account }: { account: AccountHeaderData }) {
  const id = useId();
  const [deal, ...others] = account.deals;
  const facts = [
    { label: "Domain", value: account.domain },
    { label: "Industry", value: account.industry },
    { label: "City", value: account.city },
  ].filter((fact): fact is { label: string; value: string } => fact.value !== null);
  return (
    <header className="flex flex-col gap-6" data-slot="account-header">
      <div className="flex flex-col gap-2">
        <Link
          href="/accounts"
          className="inline-flex min-h-6 w-fit items-center gap-1 rounded-sm text-muted-foreground text-sm outline-none hover:text-foreground focus-visible:focus-ring"
        >
          <ArrowLeftIcon aria-hidden="true" className="size-4" />
          Accounts
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <h1 className="min-w-0 break-words font-serif text-4xl tracking-tight">{account.name}</h1>
          <Link href={captureWithAccount(account.id)} className={linkButton()}>
            <MicIcon aria-hidden="true" data-icon="inline-start" />
            Start a debrief
          </Link>
        </div>
        {facts.length > 0 ? (
          <dl
            className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground"
            data-slot="account-facts"
          >
            {facts.map((fact, index) => (
              <div key={fact.label} className="flex min-w-0 gap-2">
                <dt className="sr-only">{fact.label}</dt>
                <dd className="break-all">
                  {index > 0 ? (
                    <span aria-hidden="true" className="me-2">
                      ·
                    </span>
                  ) : null}
                  {fact.value}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
      <section
        aria-labelledby={`${id}-deal`}
        className="flex flex-col gap-3"
        data-slot="account-deal"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 id={`${id}-deal`} className="font-medium text-base">
            {ACCOUNT_COPY.deal}
            {deal ? (
              <span className="font-normal text-muted-foreground"> · {deal.name}</span>
            ) : null}
          </h2>
          {deal && !deal.open ? <StatePill state="neutral">Closed</StatePill> : null}
        </div>
        {deal ? (
          <dl className="grid gap-3 sm:grid-cols-3">
            {deal.fields.map((field) => (
              <DealFieldCard key={field.field} field={field} currency={deal.currency} />
            ))}
          </dl>
        ) : (
          <p className="text-muted-foreground text-sm">{ACCOUNT_COPY.noDeals}</p>
        )}
        {others.length > 0 ? <OtherDeals deals={others} /> : null}
      </section>
    </header>
  );
}
