import { cn } from "@earshot/ui/lib/utils";
import localFont from "next/font/local";

// The basic letters of Instrument Sans, preloaded on every page. globals.css adds the accented
// ones, which load when a page needs them (packages/ui/src/fonts/README.md).
const instrumentSans = localFont({
  src: "../../../packages/ui/src/fonts/instrument-sans-basic.woff2",
  weight: "400 700",
  declarations: [{ prop: "font-stretch", value: "75% 100%" }],
  variable: "--font-basic",
});

/** The product's typeface, for `<html>`: in the root layout, and in the page that replaces it. */
export const fontClasses = cn("font-sans antialiased", instrumentSans.variable);
