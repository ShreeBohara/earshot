import "server-only";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { readAuditKeys } from "../audit/keys";
import { log } from "../auth";
import { MODE } from "../auth/config";
import { withViewerTenant } from "../auth/viewer";
import type { CrmConnectionDeps } from "./routes";
export function crmConnectionDeps(): CrmConnectionDeps {
  const env = getCloudflareContext().env;
  return {
    env,
    withViewerTenant,
    development: MODE === "development",
    now: () => new Date(),
    fetch: (request) => fetch(request),
    async signer() {
      const { signing } = await readAuditKeys(env, { mode: MODE, log });
      return signing.status === "configured" || signing.status === "development"
        ? signing.signer
        : null;
    },
  };
}
