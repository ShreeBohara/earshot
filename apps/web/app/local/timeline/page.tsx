import type { Metadata } from "next";
import { SavedKeysProvider } from "@/components/keys/saved-keys-provider";
import { AccountTimeline } from "@/components/timeline/account-timeline";
import { getViewer } from "@/lib/auth/viewer";
import { developmentOnly } from "@/lib/development-only";
import { SCRIPTED_MODEL } from "@/lib/timeline/model-reader";

export function generateMetadata(): Metadata {
  developmentOnly();
  return { title: "Account timeline · Earshot" };
}

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Development only. Asks the rule-based reader (no key) or, on a key the signed-in person saved on
 * this device, the model reader (Phase 7 WP1; ADR 0057). `?model=scripted` adds an offline test
 * double that needs no key, for the e2e test.
 */
export default async function LocalTimelinePage({ searchParams }: { searchParams: SearchParams }) {
  developmentOnly();
  const { model } = await searchParams;
  const { default: fixture } = await import("@earshot/evals/memory/timeline.v1.json");
  const sources = fixture.sources.map(
    ({ id, accountId, sessionId, utteranceId, recordedAt, text }) => ({
      id,
      accountId,
      sessionId,
      utteranceId,
      recordedAt,
      text,
    }),
  );
  const timeline = <AccountTimeline seed={sources} scripted={model === SCRIPTED_MODEL} />;
  const viewer = await getViewer();
  return viewer ? (
    <SavedKeysProvider viewerId={viewer.user.id}>{timeline}</SavedKeysProvider>
  ) : (
    timeline
  );
}
