import { externalAdapters } from "@earshot/crm/providers";
import { createPoolDb, pollDueMirrors } from "@earshot/db";
import { connectionContext } from "../sync/io";
/** The existing minute tick discovers immediately due backfills and five-minute incremental passes. */
export async function runMirrorCron(env: Env) {
  if (!env.DATABASE_URL?.trim()) return;
  const db = createPoolDb(env.DATABASE_URL);
  try {
    await pollDueMirrors({
      db,
      adapters: externalAdapters,
      connect: (connection) => connectionContext(env, connection),
    });
  } finally {
    await db.$client.end();
  }
}
