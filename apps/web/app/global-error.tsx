"use client";

import "@earshot/ui/globals.css";
import { StandaloneErrorMessage } from "@/components/error-message";
import { fontClasses } from "./fonts";

/**
 * When the root layout breaks. It takes that layout's place, so it brings its own document and
 * fonts, and follows the computer's theme rather than the one picked in Earshot.
 *
 * The page that Next.js builds ahead as `/_global-error` isn't this one. That one is Next's own, and
 * nothing here changes it (docs/adr/0074).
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
