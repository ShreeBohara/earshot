"use client";

import { Button } from "@earshot/ui/components/button";
import { toast } from "@earshot/ui/components/toast";
import { useTransition } from "react";
import {
  loadFinishingSampleAction,
  loadSampleDebriefsAction,
  loadTestDebriefsAction,
  type SampleDebriefsResult,
} from "@/app/actions/samples";
import { SampleHistoriesButton } from "./accounts/sample-histories";

/**
 * Settings → Data: loads the sample debriefs (pilot.v1's ten sessions), sealed and ready to review,
 * and the sample account histories (Phase 7 WP3: accounts.v1, for the account pages). Under
 * `next dev` it also offers WP3's two test debriefs, which the inbox's end-to-end tests review,
 * and a debrief that's still finishing, for the inbox's "Finishing" state.
 */
export function SampleDebriefs({ development = false }: { development?: boolean }) {
  const [pending, startTransition] = useTransition();

  function run(action: () => Promise<SampleDebriefsResult>) {
    startTransition(async () => {
      const result = await action();
      toast.add({ title: result.message, type: result.status === "error" ? "error" : "success" });
    });
  }
  const load = () => run(loadSampleDebriefsAction);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3">
        <p className="min-w-0 flex-1 text-muted-foreground text-sm">
          Ten finished debriefs from the review pilot, with 40 proposals waiting for your review. A
          few are matched to a sound-alike record on purpose. Load the demo CRM first, so their
          records link to it.
        </p>
        <Button variant="outline" size="sm" disabled={pending} onClick={load}>
          {pending ? "Loading…" : "Load sample debriefs"}
        </Button>
        {development ? (
          <>
            <Button
              variant="ghost"
              size="sm"
              disabled={pending}
              onClick={() => run(loadTestDebriefsAction)}
            >
              Load the test debriefs (development)
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={pending}
              onClick={() => run(loadFinishingSampleAction)}
            >
              Load a finishing debrief (development)
            </Button>
          </>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3">
        <p className="min-w-0 flex-1 text-muted-foreground text-sm">
          Three months of debriefs on four of the demo CRM’s companies, for the account pages: 21
          calls, each recorded on its account, with recaps and proposals. Loads the demo CRM too, if
          it isn’t loaded.
        </p>
        <SampleHistoriesButton />
      </div>
    </div>
  );
}
