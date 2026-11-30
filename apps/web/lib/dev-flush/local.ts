import { readFile } from "node:fs/promises";
import path from "node:path";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { readAuditKeys } from "../audit/keys";
import { log } from "../auth";
import { getDb } from "../db";
import { startSyncAfterResponse } from "../sync/deps";
import { receiveDevFlush } from "./receive";
export async function localFlush(request: Request) {
  const { env } = getCloudflareContext();
  return receiveDevFlush(request, {
    development:
      process.env.NODE_ENV === "development" &&
      !env.DATABASE_URL &&
      env.DEPLOY_ENV === "development",
    key: async () => {
      const file = await readFile(path.resolve(".data/dev-flush.env"), "utf8");
      return /^EARSHOT_DEV_FLUSH_SECRET=([0-9a-f]{64})\n$/.exec(file)?.[1] ?? "";
    },
    db: getDb,
    start: startSyncAfterResponse(),
    now: Date.now,
    signer: async () => {
      const { signing } = await readAuditKeys(env, { mode: "development", log });
      return signing.status === "development" || signing.status === "configured"
        ? signing.signer
        : null;
    },
  });
}
