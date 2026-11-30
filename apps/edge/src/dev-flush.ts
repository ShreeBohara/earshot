import {
  DEV_FLUSH_BYTES,
  DEV_FLUSH_EVENTS,
  DEV_FLUSH_PATH,
  type DevFlushCall,
  localFlushOrigin,
  readDevFlushBody,
  signDevFlush,
  verifyDevReceipt,
} from "@earshot/core/dev-flush";
import { ConcurrencyError } from "@earshot/events";
import type { FlushStore } from "./flush";

export function developmentFlushStore(
  env: { DEPLOY_ENV?: string; WEB_ORIGIN?: string; EARSHOT_DEV_FLUSH_SECRET?: string },
  send: typeof fetch = fetch,
): FlushStore | null {
  const origin = localFlushOrigin(env.WEB_ORIGIN),
    key = env.EARSHOT_DEV_FLUSH_SECRET;
  if (env.DEPLOY_ENV !== "development" || !origin || !key || !/^([0-9a-f]{64})$/.test(key))
    return null;
  const call = async (request: DevFlushCall): Promise<string> => {
    const body = JSON.stringify(request);
    if (new TextEncoder().encode(body).length > DEV_FLUSH_BYTES)
      throw new Error("Development flush range is too large");
    const timestamp = String(Date.now());
    const signature = await signDevFlush(body, key, timestamp);
    const response = await send(new URL(DEV_FLUSH_PATH, origin), {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        "x-earshot-flush-time": timestamp,
        "x-earshot-flush-signature": signature,
      },
      body,
    });
    if (!response.ok && response.status !== 409)
      throw new Error("Development flush store unavailable");
    const content = await readDevFlushBody(response);
    if (content === null) throw new Error("Development flush receipt too large");
    {
      const receipt = response.headers.get("x-earshot-flush-receipt") ?? "";
      if (!(await verifyDevReceipt(signature, response.status, content, receipt, key)))
        throw new Error("Development flush receipt did not verify");
    }
    if (response.status === 409 && request.op === "append") {
      const value = JSON.parse(content) as { actual?: number };
      if (Number.isSafeInteger(value.actual) && value.actual !== undefined && value.actual >= -1)
        throw new ConcurrencyError(
          request.sessionId,
          request.expected,
          value.actual,
          value.actual < request.expected ? "gap" : "stale",
        );
    }
    if (!response.ok) throw new Error("Development flush store unavailable");
    return content;
  };
  return {
    async append(tenant, sessionId, expected, events) {
      for (let i = 0; i < events.length; ) {
        let end = Math.min(i + DEV_FLUSH_EVENTS, events.length);
        const chunk = () => ({
          ...tenant,
          op: "append" as const,
          sessionId,
          expected: expected + i,
          events: [...events.slice(i, end)],
        });
        while (
          end - i > 1 &&
          new TextEncoder().encode(JSON.stringify(chunk())).length > DEV_FLUSH_BYTES
        )
          end = i + Math.floor((end - i) / 2);
        await call(chunk());
        i = end;
      }
    },
    async storedIds(tenant, sessionId, from, count = 5000) {
      const response = await call({
        ...tenant,
        op: "ids",
        sessionId,
        from,
        count: Math.min(count, 5000),
      });
      return JSON.parse(response) as string[];
    },
    async pendingJobs(tenant, sessionId) {
      await call({ ...tenant, op: "start", sessionId });
      return [];
    },
  };
}
