// Free-mail domains: an address at one says nothing about where its owner works, so the matching
// rule never links a meeting to a company by one of these domains (./match.ts). A short list on
// purpose, of the providers most people use, and the other domains each of them hands out.
import { withinDomain } from "./email";

export const FREE_MAIL_DOMAINS: readonly string[] = [
  // Google
  "gmail.com",
  "googlemail.com",
  // Microsoft
  "outlook.com",
  "hotmail.com",
  "hotmail.co.uk",
  "live.com",
  "live.co.uk",
  "msn.com",
  // Yahoo
  "yahoo.com",
  "yahoo.co.uk",
  "ymail.com",
  "rocketmail.com",
  // Apple
  "icloud.com",
  "me.com",
  "mac.com",
  // Proton
  "proton.me",
  "protonmail.com",
  "protonmail.ch",
  "pm.me",
];

/** Whether `domain` (lower case) is a free-mail domain or a subdomain of one. */
export function isFreeMail(domain: string): boolean {
  for (const free of FREE_MAIL_DOMAINS) {
    if (withinDomain(domain, free)) return true;
  }
  return false;
}
