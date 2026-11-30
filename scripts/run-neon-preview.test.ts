import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { previewUrls } from "./stage-neon-preview";

// Input defaults from neondatabase/create-branch-action v6.3.1's pinned action.yml.
// Run the real entry point with a synthetic bundle in place of the provider action.
const defaults = {
  api_host: "https://console.neon.tech/api/v2",
  prisma: "false",
  database: "neondb",
  role: "neondb_owner",
  branch_type: "default",
  ssl: "require",
  suspend_timeout: "0",
  expires_at: "",
  get_auth_url: "false",
  get_data_api_url: "false",
};

it("applies the action manifest defaults and explicit overrides with a private output file", () => {
  const workflow = parse(
    readFileSync(new URL("../.github/workflows/preview.yml", import.meta.url), "utf8"),
  );
  const steps = workflow.jobs.preview.steps;
  expect(steps[0].with.ref).toBe(workflow.jobs.preview.env.SHA);
  const checkout = steps.find(
    (step: { with?: { repository?: string } }) =>
      step.with?.repository === "neondatabase/create-branch-action",
  );
  expect(checkout.with.ref).toBe("fb620d43d4c565abaf088b848a4e28e5c4ea4d9c");
  const step = steps.find(
    (s: { name?: string }) => s.name === "Create or reuse this PR's Neon branch",
  );
  expect(step.run).toContain('"$NEON_ACTION_NODE" scripts/run-neon-preview.ts .neon-branch-action');
  expect(step.run).toContain('GITHUB_OUTPUT="$OUTPUT"');
  expect(step.env.INPUT_PARENT_BRANCH).toBe("dev");

  const directory = mkdtempSync(join(tmpdir(), "earshot-neon-action-"));
  try {
    const explicit = {
      api_key: "synthetic-test-only",
      project_id: "synthetic-project",
      parent_branch: "dev",
      branch_name: "preview/pr-93",
      expires_at: "2030-01-15T00:00:00Z",
    };
    const inputs = Object.fromEntries(
      Object.entries(defaults).map(([key, value]) => [key, { default: value }]),
    );
    const major = process.versions.node.split(".")[0];
    writeFileSync(
      join(directory, "action.yml"),
      stringify({
        inputs: { ...inputs, api_key: { required: true }, project_id: { required: true } },
        runs: { using: `node${major}`, main: "dist/index.cjs" },
      }),
    );
    mkdirSync(join(directory, "dist"));
    const direct = "postgresql://fixture:synthetic@ep-test.example.test/neondb?sslmode=require";
    const pooled = direct.replace("ep-test.", "ep-test-pooler.");
    const bundle = `
      const {appendFileSync} = require("node:fs");
      const assert = require("node:assert/strict");
      for (const [name, value] of Object.entries(${JSON.stringify({ ...defaults, ...explicit })})) {
        assert.equal(process.env["INPUT_" + name.toUpperCase()], value);
      }
      console.log("SYNTHETIC_OUTPUT_CANARY");
      appendFileSync(process.env.GITHUB_OUTPUT, ${JSON.stringify(`db_url<<direct\n${direct}\ndirect\ndb_url_pooled<<pooled\n${pooled}\npooled\n`)});
    `;
    writeFileSync(join(directory, "dist/index.cjs"), bundle);
    const output = join(directory, "private-output");
    const launcher = fileURLToPath(new URL("./run-neon-preview.ts", import.meta.url));
    const env = Object.fromEntries(
      Object.entries(explicit).map(([k, value]) => [`INPUT_${k.toUpperCase()}`, value]),
    );
    const child = spawnSync(process.execPath, [launcher, directory], {
      env: { ...env, GITHUB_OUTPUT: output },
      encoding: "utf8",
    });
    expect(child.status).toBe(0);
    expect(child.stdout + child.stderr).not.toContain("SYNTHETIC_OUTPUT_CANARY");
    expect(previewUrls(readFileSync(output, "utf8"))).toEqual({ direct, pooled });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
