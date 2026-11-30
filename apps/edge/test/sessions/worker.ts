// The real session Worker, with a recording flush sink and a controllable clock and audit signer.
// Provider results come from the synthetic device in the test client.
import { PRICE_TABLE_DATE, priceStt } from "@earshot/voice/prices";
import { readAuditSigning } from "../../src/config";
import type { FlushMessage, FlushSink } from "../../src/flush-message";
import { SessionRuntime } from "../../src/session-do";

export { default } from "../../src/index";

const SETTINGS = "CREATE TABLE IF NOT EXISTS test_settings (k TEXT PRIMARY KEY, v TEXT NOT NULL)";
const OUTBOX =
  "CREATE TABLE IF NOT EXISTS test_outbox (n INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL)";

function hasTable(sql: SqlStorage, name: string): boolean {
  return (
    sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", name).toArray()
      .length > 0
  );
}

/** A test setting in the session's own SQLite (`test_settings`), if a test set one. */
export function testSetting(sql: SqlStorage, key: string): string | undefined {
  if (!hasTable(sql, "test_settings")) return undefined;
  return sql.exec<{ v: string }>("SELECT v FROM test_settings WHERE k = ?", key).toArray()[0]?.v;
}

export function setTestSetting(sql: SqlStorage, key: string, value: string | null): void {
  sql.exec(SETTINGS);
  if (value === null) sql.exec("DELETE FROM test_settings WHERE k = ?", key);
  else sql.exec("INSERT OR REPLACE INTO test_settings (k, v) VALUES (?, ?)", key, value);
}

/** The flush messages a session has sent, in order. */
export function recordedFlushes(sql: SqlStorage): FlushMessage[] {
  if (!hasTable(sql, "test_outbox")) return [];
  return sql
    .exec<{ body: string }>("SELECT body FROM test_outbox ORDER BY n")
    .toArray()
    .map((row) => JSON.parse(row.body) as FlushMessage);
}

function recordingSink(sql: SqlStorage): FlushSink {
  return {
    async send(messages) {
      if (testSetting(sql, "sink") === "fail") throw new Error("the test sink is failing");
      sql.exec(OUTBOX);
      for (const message of messages) {
        sql.exec("INSERT INTO test_outbox (body) VALUES (?)", JSON.stringify(message));
      }
    },
  };
}

export class SessionDO extends SessionRuntime {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, {
      sink: recordingSink(ctx.storage.sql),
      priceStt,
      priceTableDate: PRICE_TABLE_DATE,
      // A test can stop the clock (`freezeClock`), so timing on a slow runner can't change what
      // a rate or window test sees.
      now: () => {
        const frozen = testSetting(ctx.storage.sql, "now");
        return frozen === undefined ? Date.now() : Number(frozen);
      },
      // A test can take the audit signing key away (`breakAuditKey`), as a deployment without
      // EARSHOT_AUDIT_SIGNING_KEY has none; otherwise development's key, as wrangler.jsonc says.
      auditSigning: async (workerEnv) =>
        testSetting(ctx.storage.sql, "audit") === "missing"
          ? { status: "missing" }
          : readAuditSigning(workerEnv),
    });
  }
}
