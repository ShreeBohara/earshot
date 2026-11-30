import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { twentyRecorder } from "../scripts/twenty/browser";

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a loopback port");
  return address.port;
}

test("the loopback recorder counts rejected write attempts and refuses redirects", async () => {
  const dir = await mkdtemp(join(tmpdir(), "earshot-recorder-test-"));
  const record = join(dir, "writes.jsonl");
  const routes: string[] = [];
  const key = "synthetic-recorder-key";
  const fixture = createServer((req, res) => {
    routes.push(req.url ?? "");
    if (req.url === "/status") res.writeHead(302, { location: "/landing" }).end();
    else res.writeHead(routes.length === 1 ? 201 : 409).end();
  });
  const relay = twentyRecorder(await listen(fixture), key, record);
  try {
    await writeFile(record, "", { mode: 0o600 });
    const origin = `http://127.0.0.1:${await listen(relay)}`;
    const path = "/rest/notes?fields=id";
    const headers = { authorization: `Bearer ${key}` };
    const body = { title: "Synthetic note" };
    const send = () =>
      fetch(origin + path, { headers, method: "POST", body: JSON.stringify(body) });
    expect((await fetch(origin + path)).status).toBe(403);
    expect((await send()).status).toBe(201);
    expect((await send()).status).toBe(409);
    expect((await fetch(`${origin}/status`, { headers })).status).toBe(502);
    expect(routes).toEqual([path, path, "/status"]);
    const written = { method: "POST", path: "/rest/notes", body };
    const entries = (await readFile(record, "utf8"))
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s));
    expect(entries).toEqual([written, written]);
  } finally {
    for (const server of [relay, fixture]) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await rm(dir, { recursive: true, force: true });
  }
});
