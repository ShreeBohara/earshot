import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { CrmContext } from "@earshot/crm";

export type TwentyFault = "loseReply" | "repeat" | "rateLimit";

/** One-shot faults on registered client-chosen IDs. All upstream calls go to one local fixture. */
export async function startTwentyFaultProxy(upstream: CrmContext) {
  const origin = upstream.connection.apiBase;
  const token = randomUUID();
  const faults = new Map<string, TwentyFault>();
  const applied = { loseReply: 0, repeat: 0, rateLimit: 0 };
  const server = createServer(async (req, res) => {
    try {
      if (req.headers["x-fixture-token"] !== token) {
        res.writeHead(403).end();
        return;
      }
      const url = new URL(req.url ?? "/", origin);
      if (url.origin !== origin || !url.pathname.startsWith("/rest/")) {
        res.writeHead(400).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString("utf8");
      const id = body.length && req.method === "POST" ? JSON.parse(body).id : null;
      const fault = faults.get(id);
      faults.delete(id);
      if (fault === "rateLimit") {
        applied.rateLimit++;
        res
          .writeHead(429, { "retry-after": "1", "content-type": "application/json" })
          .end('{"error":"too many requests"}');
        return;
      }
      const send = () =>
        upstream.fetch(
          new Request(url, {
            method: req.method ?? "GET",
            headers: { "content-type": "application/json" },
            ...(body ? { body } : {}),
            redirect: "error",
          }),
          { kind: req.method === "GET" ? "read" : "write" },
        );
      let answer = await send();
      let bytes = Buffer.from(await answer.arrayBuffer());
      if (answer.ok && fault === "loseReply") {
        applied.loseReply++;
        res.destroy();
        return;
      }
      if (answer.ok && fault === "repeat") {
        // The first request committed. Deliver the second real response to the adapter.
        answer = await send();
        bytes = Buffer.from(await answer.arrayBuffer());
        applied.repeat++;
      }
      res
        .writeHead(answer.status, {
          "content-type": answer.headers.get("content-type") ?? "application/json",
        })
        .end(bytes);
    } catch {
      res.writeHead(502).end('{"error":"local fixture proxy failed"}');
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Local fault proxy has no port");
  const local = `http://127.0.0.1:${addr.port}`;
  const ctx: CrmContext = {
    connection: upstream.connection,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.origin !== origin) throw new Error("Unexpected CRM origin");
      const headers = new Headers({ "x-fixture-token": token });
      const body = request.body === null ? undefined : await request.text();
      return fetch(local + url.pathname + url.search, {
        method: request.method,
        headers,
        ...(body === undefined ? {} : { body }),
        redirect: "error",
      });
    },
  };
  return {
    ctx,
    faults,
    applied,
    async close() {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
