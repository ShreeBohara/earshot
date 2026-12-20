import { demoCrmStatus } from "@earshot/db";
import type { Metadata } from "next";
import Link from "next/link";
import { SampleCalendarButton } from "@/components/calendar/sample-calendar-button";
import { DemoCrmSettings } from "@/components/demo-crm-controls";
import { SampleDebriefs } from "@/components/sample-debriefs";
import { SettingsSection } from "@/components/settings-section";
import { MODE } from "@/lib/auth/config";
import { requireViewer, withViewerTenant } from "@/lib/auth/viewer";
import { describeDemoCrm } from "@/lib/demo-crm";

export const metadata: Metadata = { title: "Data · Settings · Earshot" };

/**
 * What's in the workspace besides your own captures: the demo CRM, sample debriefs, and the sample
 * calendar.
 */
export default async function DataSettingsPage() {
  const viewer = await requireViewer("/settings/data");
  const { loaded, total, counts } = await withViewerTenant((tx) => demoCrmStatus(tx), viewer);

  return (
    <div className="flex flex-col gap-10">
      <header className="flex flex-col gap-2">
        <h1 className="font-serif text-4xl tracking-tight">Data</h1>
        <p className="max-w-prose text-pretty text-muted-foreground">
          Sample data for your workspace. To download everything Earshot stores about you, go to{" "}
          <Link
            href="/settings/account#data"
            className="rounded-sm underline underline-offset-4 outline-none hover:text-foreground focus-visible:focus-ring"
          >
            Account
          </Link>
          .
        </p>
      </header>

      <SettingsSection
        id="demo-crm"
        title="Demo CRM"
        description={`${describeDemoCrm(counts)}. It gives Earshot a CRM to match names against before you connect a real one. Removing it deletes only the demo records.`}
      >
        <DemoCrmSettings loaded={loaded} total={total} />
      </SettingsSection>

      <SettingsSection
        id="sample-debriefs"
        title="Sample debriefs"
        description="Finished debriefs to review in the inbox before you record your own. They're added as your sessions; loading them again adds nothing."
      >
        <SampleDebriefs development={MODE === "development"} />
      </SettingsSection>

      <SettingsSection
        id="sample-calendar"
        title="Sample calendar"
        description="Meetings for the sample account histories’ companies, from tomorrow on: recurring and one-off, in three time zones, and an internal one that matches no account. It loads the demo CRM too, which its meetings match against. Loading it again moves them to this week."
      >
        <div className="flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3">
          <p className="min-w-0 flex-1 text-muted-foreground text-sm">
            See the meetings and their accounts in{" "}
            <Link
              href="/settings/calendar"
              className="rounded-sm underline underline-offset-4 outline-none hover:text-foreground focus-visible:focus-ring"
            >
              Calendar
            </Link>
            .
          </p>
          <SampleCalendarButton />
        </div>
      </SettingsSection>
    </div>
  );
}
