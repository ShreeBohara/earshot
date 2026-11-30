import "server-only";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { after } from "next/server";
import { readAuditKeys } from "../audit/keys";
import { log } from "../auth";
import { MODE } from "../auth/config";
import { dispatchSyncViaEdge } from "../auth/edge";
import { getDb } from "../db";
import type { StartSync } from "./start";
import { dispatchToEdge } from "./start";

/**
 * Where this request's sync jobs start once it has answered (`after`): the development runner in
 * process under zero-setup `next dev` (no DATABASE_URL), the edge Worker's `dispatchSync`
 * everywhere else.
 */
export function startSyncAfterResponse(): StartSync {
  return (jobs) => {
    if (jobs.length === 0) return;
    const { env } = getCloudflareContext();
    after(async () => {
      if (process.env.NODE_ENV === "development" && !env.DATABASE_URL) {
        const { runSyncInProcess } = await import("./dev-runner");
        await runSyncInProcess(jobs, {
          db: await getDb(),
          crmEnv: () => env,
          log,
          signer: async () => {
            const { signing } = await readAuditKeys(env, { mode: MODE, log });
            return signing.status === "configured" || signing.status === "development"
              ? signing.signer
              : null;
          },
        });
        return;
      }
      await dispatchToEdge(dispatchSyncViaEdge(), jobs, log);
    });
  };
}
