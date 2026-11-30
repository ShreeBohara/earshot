// Record each write attempt before forwarding it to disposable Twenty. Neither request headers nor the fixture
// credential enter the recording. The only upstream is the loopback origin the runner started.
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

export function twentyRecorder(port: number, key: string, record: string) {
  const origin = new URL(`http://127.0.0.1:${port}`).origin;
  return createServer(async (req, res) => {
    try {
      if (
        req.headers.authorization !== `Bearer ${key}` ||
        !req.url?.startsWith("/") ||
        req.url.startsWith("//")
      ) {
        res.writeHead(403).end();
        return;
      }
      const url = new URL(req.url, origin);
      if (url.origin !== origin) {
        res.writeHead(403).end();
        return;
      }
      const chunks = [];
      for await (const bytes of req) chunks.push(Buffer.from(bytes));
      const body = Buffer.concat(chunks).toString("utf8"),
        method = req.method ?? "GET";
      if (
        ["POST", "PATCH", "PUT", "DELETE"].includes(method) &&
        url.pathname.startsWith("/rest/")
      ) {
        await appendFile(
          record,
          JSON.stringify({ method, path: url.pathname, body: body ? JSON.parse(body) : null }) +
            "\n",
        );
      }
      // Only the request target comes from the browser. Node connects the socket to the
      // runner's loopback port and never follows an upstream Location header.
      const answer = await new Promise<IncomingMessage>((resolve, reject) => {
        const outbound = request(
          {
            hostname: "127.0.0.1",
            port,
            path: url.pathname + url.search,
            method,
            headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
          },
          resolve,
        );
        outbound.once("error", reject);
        outbound.end(body);
      });
      const status = answer.statusCode ?? 502;
      if ([301, 302, 303, 307, 308].includes(status)) {
        answer.resume();
        res.writeHead(502).end();
        return;
      }
      res.writeHead(status, {
        "content-type": answer.headers["content-type"] ?? "application/json",
      });
      await pipeline(answer, res);
    } catch {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    }
  });
}

export async function browserGate(origin: string, key: string) {
  const upstream = new URL(origin);
  if (
    upstream.protocol !== "http:" ||
    upstream.hostname !== "127.0.0.1" ||
    origin !== upstream.origin ||
    !key
  )
    throw new Error("A disposable loopback Twenty fixture is required");
  const dir = await mkdtemp(join(tmpdir(), "earshot-twenty-browser-")),
    record = join(dir, "writes.jsonl");
  await writeFile(record, "", { mode: 0o600 });
  const relay = twentyRecorder(Number(upstream.port || 80), key, record);
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  const port = relay.address();
  if (!port || typeof port === "string") throw new Error("No local recorder");
  const proxy = `http://127.0.0.1:${port.port}`;
  const web = fileURLToPath(new URL("../../../../apps/web/", import.meta.url));
  let child: ChildProcess | undefined;
  const interrupt = () => child?.kill("SIGTERM");
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    child = spawn(
      process.execPath,
      [
        join(web, "node_modules/@playwright/test/cli.js"),
        "test",
        "-c",
        "playwright.twenty.config.ts",
      ],
      {
        cwd: web,
        stdio: "inherit",
        env: {
          ...process.env,
          CI: "1",
          EARSHOT_TWENTY_TEST_ORIGIN: origin,
          EARSHOT_TWENTY_TEST_KEY: key,
          EARSHOT_TWENTY_ORIGINS: proxy,
          EARSHOT_TWENTY_RECORDING: record,
          EARSHOT_CRM_MASTER_KEY: randomBytes(32).toString("base64"),
        },
      },
    );
    const [code] = await once(child, "close");
    if (code !== 0) throw new Error("Twenty browser acceptance failed");
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    relay.closeAllConnections();
    await new Promise<void>((r) => relay.close(() => r()));
    await rm(dir, { recursive: true, force: true });
  }
}
