import type { Metadata } from "next";
import { StandaloneMessage } from "@/components/page-message";

export const metadata: Metadata = { title: "Page not found · Earshot" };

/** An address with nothing at it, and a page that isn't there on a built copy. */
export default function NotFound() {
  return (
    <StandaloneMessage title="Page not found">
      There’s nothing at this address. The link may be old, or have a typo in it.
    </StandaloneMessage>
  );
}
