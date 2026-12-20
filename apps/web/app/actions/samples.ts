"use server";

import sampleCalendarFixture from "@earshot/calendar/fixtures/sample-calendar.ics";
import { importSessionLog, loadDemoCrm } from "@earshot/db";
import { revalidatePath } from "next/cache";
import { hasCrmConnection } from "@/lib/accounts/load";
import { log } from "@/lib/auth";
import { MODE } from "@/lib/auth/config";
import { requireViewer, withViewerTenant } from "@/lib/auth/viewer";
import { loadSampleCalendar } from "@/lib/calendar/sample";
import {
  ACCOUNT_HISTORIES,
  FINISHING_SAMPLE,
  SAMPLE_DEBRIEFS,
  type SampleDebrief,
  TEST_DEBRIEFS,
} from "@/lib/samples";

export type SampleDebriefsResult = { status: "done" | "error"; message: string };

/**
 * Loads debriefs into the viewer's workspace as the viewer's own sealed sessions, pointing their
 * records at the demo CRM's rows when it's loaded (`importSessionLog`). Loading them again adds
 * nothing. `what` names them in the message: "sample" or "test".
 */
async function loadDebriefs(
  debriefs: readonly SampleDebrief[],
  what: "sample" | "test",
): Promise<SampleDebriefsResult> {
  // Outside the try: a missing session redirects to sign-in, which must not be caught.
  const viewer = await requireViewer("/settings/data");
  try {
    const results = await withViewerTenant(async (tx) => {
      const imported = [];
      for (const debrief of debriefs) {
        imported.push(await importSessionLog(tx, debrief.jsonl, { mapDemoIds: true }));
      }
      return imported;
    }, viewer);
    revalidatePath("/settings/data");
    const created = results.filter((result) => result.created).length;
    const proposals = results
      .filter((result) => result.created)
      .reduce((sum, result) => sum + result.proposals, 0);
    return {
      status: "done",
      message:
        created === 0
          ? `The ${what} debriefs are already loaded.`
          : `Loaded ${created} ${what} debrief${created === 1 ? "" : "s"}, with ${proposals} proposals to review.`,
    };
  } catch (error) {
    log.error(`${what} debriefs load failed`, { error });
    return { status: "error", message: `The ${what} debriefs didn't load. Try again.` };
  }
}

/** Settings → Data's "Load sample debriefs": pilot.v1's ten sessions (WP7). */
export async function loadSampleDebriefsAction(): Promise<SampleDebriefsResult> {
  return loadDebriefs(SAMPLE_DEBRIEFS, "sample");
}

/**
 * Settings → Data's and /accounts' "Load sample account histories" (Phase 7 WP3): accounts.v1's 21
 * debriefs on four demo companies, each recorded on its company. They need the demo CRM, so it's
 * loaded first when it isn't (adding only what's missing), unless a CRM is connected: then the
 * workspace's accounts are that CRM's, and the samples would only add a second, made-up set.
 */
export async function loadSampleAccountHistoriesAction(): Promise<SampleDebriefsResult> {
  // Outside the try: a missing session redirects to sign-in, which must not be caught.
  const viewer = await requireViewer("/accounts");
  try {
    const outcome = await withViewerTenant(async (tx) => {
      if (await hasCrmConnection(tx, viewer.workspaceId)) return null;
      await loadDemoCrm(tx);
      const imported = [];
      for (const history of ACCOUNT_HISTORIES) {
        imported.push(
          await importSessionLog(tx, history.jsonl, {
            mapDemoIds: true,
            focusEntityId: history.focus,
          }),
        );
      }
      return imported;
    }, viewer);
    if (outcome === null) {
      return {
        status: "error",
        message:
          "The sample account histories use the demo CRM, and this workspace is connected to a CRM.",
      };
    }
    revalidatePath("/settings/data");
    revalidatePath("/accounts");
    const created = outcome.filter((result) => result.created).length;
    const accounts = new Set(ACCOUNT_HISTORIES.map((history) => history.focus)).size;
    return {
      status: "done",
      message:
        created === 0
          ? "The sample account histories are already loaded."
          : `Loaded ${created} sample debrief${created === 1 ? "" : "s"} on ${accounts} accounts.`,
    };
  } catch (error) {
    log.error("sample account histories load failed", { error });
    return { status: "error", message: "The sample account histories didn't load. Try again." };
  }
}

/**
 * Settings → Data's "Load sample calendar" (Phase 7 WP5a): a week of meetings with the sample
 * account histories' four companies, from tomorrow, as the viewer's sample calendar. Like the
 * histories it matches against the demo CRM, so it loads that first, and it's refused when a CRM
 * is connected. Loading it again moves its meetings to the current week.
 */
export async function loadSampleCalendarAction(): Promise<SampleDebriefsResult> {
  // Outside the try: a missing session redirects to sign-in, which must not be caught.
  const viewer = await requireViewer("/settings/data");
  try {
    const outcome = await withViewerTenant(async (tx) => {
      if (await hasCrmConnection(tx, viewer.workspaceId)) return null;
      await loadDemoCrm(tx);
      return loadSampleCalendar(tx, {
        fixture: sampleCalendarFixture,
        now: new Date(),
        viewerEmail: viewer.user.email,
      });
    }, viewer);
    if (outcome === null) {
      return {
        status: "error",
        message: "The sample calendar uses the demo CRM, and this workspace is connected to a CRM.",
      };
    }
    if (!outcome.result.ok) {
      return {
        status: "error",
        message: "You have five calendars, the most Earshot keeps. Remove one to load the sample.",
      };
    }
    revalidatePath("/settings/data");
    revalidatePath("/settings/calendar");
    return {
      status: "done",
      message: `Loaded the sample calendar: ${outcome.meetings} meetings in the next two weeks.`,
    };
  } catch (error) {
    log.error("sample calendar load failed", { error });
    return { status: "error", message: "The sample calendar didn't load. Try again." };
  }
}

/**
 * Development only: WP3's two debriefs, a card in every tier in seven, for the inbox's
 * end-to-end tests. Refused anywhere else.
 */
export async function loadTestDebriefsAction(): Promise<SampleDebriefsResult> {
  if (MODE !== "development") {
    await requireViewer("/settings/data");
    return { status: "error", message: "Those debriefs are for development only." };
  }
  return loadDebriefs(TEST_DEBRIEFS, "test");
}

/**
 * Development only: loads a debrief that's still finishing (ended, not sealed), so the inbox's
 * "Finishing" state can be seen and tested under zero-setup `next dev`, where no flush seals one.
 * Refused anywhere else.
 */
export async function loadFinishingSampleAction(): Promise<SampleDebriefsResult> {
  const viewer = await requireViewer("/settings/data");
  if (MODE !== "development") {
    return { status: "error", message: "That sample is for development only." };
  }
  try {
    const result = await withViewerTenant(
      (tx) => importSessionLog(tx, FINISHING_SAMPLE.jsonl, { mapDemoIds: true, seal: false }),
      viewer,
    );
    revalidatePath("/settings/data");
    return {
      status: "done",
      message: result.created
        ? "Loaded a debrief that's still finishing. The inbox shows it under Finishing."
        : "The finishing debrief is already loaded.",
    };
  } catch (error) {
    log.error("finishing sample load failed", { error });
    return { status: "error", message: "The finishing debrief didn't load. Try again." };
  }
}
