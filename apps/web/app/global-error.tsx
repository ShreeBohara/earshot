"use client";

import "@earshot/ui/globals.css";
import { StandaloneErrorMessage } from "@/components/error-message";
import { fontClasses } from "./fonts";

/**
 * When the root layout breaks. It takes that layout's place, so it brings its own document and
 * fonts, and follows the computer's theme rather than the one picked in Earshot.
 *
 * Next.js also builds it ahead of time, as the page of last resort. That copy has no nonce, so the
 * security policy runs none of its scripts (docs/adr/0074). It has to be a whole page without them.
 */
export default function GlobalError({ error }: { error: unknown }) {
  return (
    <html lang="en" className={fontClasses}>
      <body>
        <title>Something went wrong · Earshot</title>
        <StandaloneErrorMessage error={error} />
      </body>
    </html>
  );
}
