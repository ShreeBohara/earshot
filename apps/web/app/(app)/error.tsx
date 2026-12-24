"use client";

import { AppErrorMessage } from "@/components/app-error-message";

/** When a signed-in page breaks. The layout's header, and a debrief that's running, carry on. */
export default function AppErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  return <AppErrorMessage error={error} retry={retry} />;
}
