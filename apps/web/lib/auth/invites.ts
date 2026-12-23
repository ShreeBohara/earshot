// Who may create an account (docs/adr/0072). Pure: no Cloudflare or Next imports, so the deploy
// preflight (scripts/deploy-config.ts) checks the list with the code that applies it.
//
// Only creating an account asks for an invitation. Signing in to one that exists never does, so
// taking an address off the list doesn't lock its owner out.

/** `EARSHOT_INVITED_EMAILS=*`: anyone may create an account. */
const ANYONE = "*";

export type SignUpPolicy =
  | { readonly kind: "open" }
  | {
      readonly kind: "invited";
      /** The addresses that may create an account, normalized. Empty: nobody new. */
      readonly emails: ReadonlySet<string>;
      /** How many entries of the list were dropped because they aren't email addresses. */
      readonly ignored: number;
    };

/**
 * One form per address: no surrounding space, lower case. Nothing cleverer, so `ana+crm@` and
 * `ana@` stay two addresses, and an invitation is only ever good for the address that was written.
 */
function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

/** Enough to catch a typo or a pasted name. Whether an address exists only its mail server knows. */
function isEmailAddress(entry: string): boolean {
  if (/[<>()[\]"'*\\]/.test(entry)) return false;
  const at = entry.indexOf("@");
  const domain = entry.slice(at + 1);
  return (
    at > 0 &&
    !domain.includes("@") &&
    domain.includes(".") &&
    !domain.startsWith(".") &&
    !domain.endsWith(".")
  );
}

/** Reads a list separated by commas, semicolons, spaces, or line breaks. */
export function parseInvitedEmails(raw: string): { emails: ReadonlySet<string>; ignored: number } {
  const entries = raw.split(/[\s,;]/).filter(Boolean);
  const emails = entries.filter(isEmailAddress).map(normalizeEmail);
  return { emails: new Set(emails), ignored: entries.length - emails.length };
}

/**
 * The policy for a server. `list` is `EARSHOT_INVITED_EMAILS`. With a list, only its addresses may
 * create an account, wherever the server runs. Without one, a server on this machine lets anyone in,
 * and a hosted one lets nobody new in: a forgotten setting must not open the door.
 */
export function signUpPolicy(
  list: string | undefined,
  { hosted }: { hosted: boolean },
): SignUpPolicy {
  const raw = list?.trim();
  if (raw === ANYONE) return { kind: "open" };
  if (raw) return { kind: "invited", ...parseInvitedEmails(raw) };
  return hosted ? { kind: "invited", emails: new Set(), ignored: 0 } : { kind: "open" };
}

/** The sign-in page reads these codes back from `?error=`. */
export const NOT_INVITED = "NOT_INVITED";
/**
 * Better Auth's own code for an unverified provider address that matches an existing account. An
 * unverified address with no account gets the same one, so the answer never says which it was.
 */
export const UNVERIFIED_EMAIL = "account_not_linked";

/** Why this person may not create an account, or null when they may. */
export function signUpRefusal(
  policy: SignUpPolicy,
  user: { email: string; emailVerified?: boolean | undefined },
): typeof NOT_INVITED | typeof UNVERIFIED_EMAIL | null {
  if (policy.kind === "open") return null;
  // Before the list is read: anyone can type an invited address into a provider's profile.
  if (user.emailVerified !== true) return UNVERIFIED_EMAIL;
  return policy.emails.has(normalizeEmail(user.email)) ? null : NOT_INVITED;
}
