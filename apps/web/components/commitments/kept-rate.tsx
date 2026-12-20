import { useId } from "react";
import { LEDGER_COPY, percentWords, RATE_WHO, rateDetail } from "@/lib/commitments/copy";
import type { CommitmentOwner, KeptRates } from "@/lib/commitments/types";

const OWNERS: readonly CommitmentOwner[] = ["rep", "prospect"];

/**
 * The kept rate (Phase 7 WP4): a row of two stat tiles, the rep's promises and the customers',
 * each kept ÷ (kept + missed) over the commitments due in the last 90 days, with its counts, or
 * what it still needs before it means anything. Server-component safe.
 */
export function KeptRate({ rates }: { rates: KeptRates }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} data-slot="kept-rate">
      <h2 id={headingId} className="sr-only">
        {LEDGER_COPY.keptRate}
      </h2>
      <dl className="grid grid-cols-2 gap-3">
        {OWNERS.map((owner) => {
          const rate = rates[owner];
          const percent = percentWords(rate);
          return (
            <div
              key={owner}
              className="flex min-w-0 flex-col gap-1 rounded-xl border bg-card px-3 py-3 text-card-foreground sm:px-4"
              data-owner={owner}
            >
              <dt className="text-muted-foreground text-sm">{RATE_WHO[owner]} kept</dt>
              <dd className="font-semibold text-2xl" data-slot="kept-rate-value">
                {percent ?? (
                  <>
                    <span aria-hidden="true">–</span>
                    <span className="sr-only">{LEDGER_COPY.notEnough}</span>
                  </>
                )}
              </dd>
              <dd className="text-pretty text-muted-foreground text-xs">{rateDetail(rate)}</dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
