// Calendar addresses (Phase 7 WP5a, docs/adr/0060). A private ICS address is a bearer secret:
// anyone holding it reads the calendar. Earshot seals it as it seals a CRM credential (ADR 0043):
// its own AES-256-GCM data key, wrapped by the CRM master key, with a context that binds the
// ciphertext to its workspace, user, and feed, so a sealed address can't be moved to another row.
// Reusing the CRM master key means no new secret to deploy; changing that key means adding the
// calendar addresses again, as it means reconnecting CRM accounts.
import { importMasterKey } from "./vault";

/**
 * The development-only master key, for `next dev`, `wrangler dev`, and tests, so a fresh clone
 * can add a calendar address with no setup: 32 readable bytes, public on purpose, and refused
 * outside development.
 */
export const DEV_CALENDAR_MASTER_KEY = btoa("earshot-development-calendar-key");

export interface CalendarKeyEnvironment {
  readonly EARSHOT_CRM_MASTER_KEY?: string | undefined;
}

/**
 * The key that seals calendar addresses: the CRM master key when it is set; otherwise, in
 * development only, the committed development key; otherwise null, and calendar addresses are
 * refused. A malformed key, or the development key outside development, throws, naming the
 * variable and never quoting it. `development` is the caller's call, as for the audit key: `next
 * dev` in the web app, `DEPLOY_ENV=development` in the edge Worker.
 */
export async function calendarMasterKey(
  env: CalendarKeyEnvironment,
  { development }: { readonly development: boolean },
): Promise<CryptoKey | null> {
  const value = env.EARSHOT_CRM_MASTER_KEY?.trim();
  if (!value) return development ? importMasterKey(DEV_CALENDAR_MASTER_KEY) : null;
  if (!development && value === DEV_CALENDAR_MASTER_KEY) {
    throw new Error(
      "EARSHOT_CRM_MASTER_KEY is the development-only calendar key, which only development accepts.",
    );
  }
  try {
    return await importMasterKey(value);
  } catch (error) {
    throw new Error("EARSHOT_CRM_MASTER_KEY is set, but it isn't a usable master key.", {
      cause: error,
    });
  }
}

export interface CalendarFeedIdentity {
  readonly workspaceId: string;
  readonly userId: string;
  readonly feedId: string;
}

/** The context a calendar address is sealed under: versioned, and bound to its feed's row. */
export function calendarKeyContext(feed: CalendarFeedIdentity): string {
  return JSON.stringify(["earshot:calendar:v1", feed.workspaceId, feed.userId, feed.feedId]);
}
