import { cn } from "@earshot/ui/lib/utils";
import { Geist, Geist_Mono, Instrument_Serif } from "next/font/google";

const sans = Geist({ subsets: ["latin"], variable: "--font-sans" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-mono" });
const serif = Instrument_Serif({
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
  variable: "--font-serif",
});

/** The product's typefaces, for `<html>`: in the root layout, and in the page that replaces it. */
export const fontClasses = cn(
  "font-sans antialiased",
  sans.variable,
  mono.variable,
  serif.variable,
);
