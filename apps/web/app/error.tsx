"use client";

import { StandaloneErrorMessage } from "@/components/error-message";

/** When a page outside the signed-in ones breaks, or the signed-in layout itself does. */
export default function ErrorPage({ error }: { error: unknown }) {
  return <StandaloneErrorMessage error={error} />;
}
