import "@earshot/ui/globals.css";
import { cn } from "@earshot/ui/lib/utils";
import type { Metadata } from "next";
import { Geist, Geist_Mono, Instrument_Serif } from "next/font/google";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import { ThemeProvider } from "@/components/theme-provider";
import { NONCE_HEADER } from "@/lib/security/nonce";

const sans = Geist({ subsets: ["latin"], variable: "--font-sans" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-mono" });
const serif = Instrument_Serif({
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
  variable: "--font-serif",
});

export const metadata: Metadata = {
  title: "Earshot",
  description:
    "The open-source, verifiable voice layer for your CRM. Say it once, check it in seconds, sync it with proof.",
};

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  // The policy (proxy.ts) runs an inline script only if it carries this response's nonce. Reading
  // it here also has every page rendered for its visitor: one built ahead of time has no nonce, so
  // none of its scripts would run (docs/adr/0074).
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined;
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={cn("font-sans antialiased", sans.variable, mono.variable, serif.variable)}
    >
      <body>
        <ThemeProvider nonce={nonce}>{children}</ThemeProvider>
      </body>
    </html>
  );
}
