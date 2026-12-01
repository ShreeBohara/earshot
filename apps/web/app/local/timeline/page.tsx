import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccountTimeline } from "@/components/timeline/account-timeline";

export const metadata: Metadata = { title: "Account timeline · Earshot" };

export default async function LocalTimelinePage() {
  if (process.env.NODE_ENV !== "development") notFound();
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
  return <AccountTimeline seed={sources} />;
}
