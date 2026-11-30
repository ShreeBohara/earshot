import {
  DEV_FLUSH_PATH,
  DevFlushCall,
  localFlushOrigin,
  readDevFlushBody,
  signDevReceipt,
  verifyDevFlush,
} from "@earshot/core/dev-flush";
import { schema, withTenant } from "@earshot/db";
import { ConcurrencyError } from "@earshot/events";
import type { AuditSigner } from "@earshot/keys/server";
import { and, asc, eq, gte } from "drizzle-orm";
import { postgresFlushStore } from "../../../edge/src/flush";
import type { AppDb } from "../db/types";
import type { StartSync } from "../sync/start";

type Receiver = {
  key: () => Promise<string>;
  db: () => Promise<AppDb>;
  signer: () => Promise<AuditSigner | null>;
  start: StartSync;
  now: () => number;
  development: boolean;
};
const reject = (status: number) => new Response(null, { status });
export async function receiveDevFlush(request: Request, deps: Receiver): Promise<Response> {
  const url = new URL(request.url);
  if (
    !deps.development ||
    url.pathname !== DEV_FLUSH_PATH ||
    !localFlushOrigin(url.origin) ||
    request.headers.get("origin") !== null ||
    request.headers.has("sec-fetch-mode") ||
    request.method !== "POST"
  )
    return reject(404);
  const timestamp = request.headers.get("x-earshot-flush-time") ?? "",
    signature = request.headers.get("x-earshot-flush-signature") ?? "";
  if (!/^\d{13}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signature)) return reject(403);
  let body: string | null;
  try {
    body = await readDevFlushBody(request);
  } catch {
    return reject(400);
  }
  if (body === null) return reject(413);
  const key = await deps.key();
  if (!(await verifyDevFlush(body, key, timestamp, signature, deps.now()))) return reject(403);
  const receipt = async (status: number, value?: unknown) => {
    const body = value === undefined ? "" : JSON.stringify(value);
    return new Response(value === undefined ? null : body, {
      status,
      headers: {
        "content-type": "application/json",
        "x-earshot-flush-receipt": await signDevReceipt(signature, status, body, key),
      },
    });
  };
  let input: unknown;
  try {
    input = JSON.parse(body);
  } catch {
    return reject(400);
  }
  const parsed = DevFlushCall.safeParse(input);
  if (!parsed.success) return reject(400);
  const call = parsed.data,
    tenant = { userId: call.userId, workspaceId: call.workspaceId },
    db = await deps.db();
  const allowed = await withTenant(
    db,
    tenant,
    async (tx) =>
      (
        await tx
          .select({ id: schema.sessions.id })
          .from(schema.sessions)
          .where(
            and(
              eq(schema.sessions.id, call.sessionId),
              eq(schema.sessions.workspaceId, call.workspaceId),
              eq(schema.sessions.userId, call.userId),
            ),
          )
          .limit(1)
      ).length === 1,
  );
  if (!allowed) return reject(404);
  if (call.op === "ids") {
    const ids = await withTenant(db, tenant, (tx) =>
      tx
        .select({ id: schema.sessionEvents.id })
        .from(schema.sessionEvents)
        .where(
          and(
            eq(schema.sessionEvents.workspaceId, call.workspaceId),
            eq(schema.sessionEvents.sessionId, call.sessionId),
            gte(schema.sessionEvents.seq, call.from),
          ),
        )
        .orderBy(asc(schema.sessionEvents.seq))
        .limit(call.count),
    );
    return receipt(
      200,
      ids.map((row) => row.id),
    );
  }
  const store = postgresFlushStore(db, { signer: await deps.signer() });
  if (call.op === "start") {
    deps.start(await store.pendingJobs(tenant, call.sessionId));
    return receipt(204);
  }
  if (!call.events.every((event, i) => event.seq === call.expected + 1 + i)) return reject(400);
  try {
    await store.append(tenant, call.sessionId, call.expected, call.events);
  } catch (error) {
    if (error instanceof ConcurrencyError) return receipt(409, { actual: error.actualLastSeq });
    return reject(503);
  }
  return receipt(204);
}
