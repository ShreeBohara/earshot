import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../scripts/check-worker-bundle.mjs", import.meta.url));

// As Next 16.4 writes them: its own error page, and a file.
const ALWAYS = {
  "/_global-error": { routeType: "page", dataRoute: "/_global-error.rsc" },
  "/favicon.ico": { routeType: "route", dataRoute: null },
};

let bundle: string;
beforeEach(() => {
  bundle = mkdtempSync(path.join(tmpdir(), "earshot-bundle-"));
  mkdirSync(path.join(bundle, ".next"));
  writeFileSync(path.join(bundle, "worker.js"), "export default {}");
});
afterEach(() => rmSync(bundle, { recursive: true }));

function check(manifest?: object) {
  if (manifest)
    writeFileSync(path.join(bundle, ".next/prerender-manifest.json"), JSON.stringify(manifest));
  const { status, stderr } = spawnSync(process.execPath, [SCRIPT, bundle], { encoding: "utf8" });
  return { status, stderr };
}

describe("the Worker bundle check, on pages built ahead of time", () => {
  it("passes when Next built only what it always does", () => {
    expect(check({ routes: ALWAYS, dynamicRoutes: {} })).toEqual({ status: 0, stderr: "" });
  });

  it("fails on any other page, and names it", () => {
    const { status, stderr } = check({
      routes: { ...ALWAYS, "/demo": { routeType: "page", dataRoute: "/demo.rsc" } },
      dynamicRoutes: { "/help/[topic]": { dataRoute: "/help/[topic].rsc" } },
    });
    expect(status).toBe(1);
    expect(stderr).toContain("/demo");
    expect(stderr).toContain("/help/[topic]");
    expect(stderr).not.toContain("favicon");
  });

  it("fails when it can't tell", () => {
    expect(check()).toMatchObject({ status: 1 });
  });
});
