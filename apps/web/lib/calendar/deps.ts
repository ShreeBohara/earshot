import "server-only";
import { calendarMasterKey } from "@earshot/keys/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { MODE } from "../auth/config";
import { consumeRateLimit } from "../auth/throttle";
import { withViewerTenant } from "../auth/viewer";
import { getDb } from "../db";
import { calendarFetcher } from "./fetcher";
import type { CalendarRouteDeps } from "./routes";

/** The calendar routes' dependencies for this request. */
export function calendarRouteDeps(): CalendarRouteDeps {
  const env = getCloudflareContext().env;
  const development = MODE === "development";
  return {
    withViewerTenant,
    fetcher: calendarFetcher,
    masterKey: () => calendarMasterKey(env, { development }),
    rateLimit: async (key, rule) => consumeRateLimit(await getDb(), key, rule),
    db: getDb,
    development,
    now: () => new Date(),
  };
}
