import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/** The step of ci.yml's production deploy that migrates the databases, run with a made-up `pnpm`. */
function migrate(env: { DEV_URL: string; PROD_URL: string }, failOn = "") {
  const workflow = parse(
    readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"),
  );
  const step = workflow.jobs["deploy-production"].steps.find((s: { run?: string }) =>
    s.run?.includes("db:migrate"),
  );
  const directory = mkdtempSync(join(tmpdir(), "earshot-migrate-"));
  try {
    const log = join(directory, "log");
    writeFileSync(log, "");
    writeFileSync(
      join(directory, "pnpm"),
      // Each command comes as `pnpm --silent run:quietly packages/db pnpm <script>`.
      `#!/bin/sh\nshift 4\necho "$DATABASE_URL_DIRECT $*" >> "${log}"\n[ "$DATABASE_URL_DIRECT" != "${failOn}" ]\n`,
      { mode: 0o755 },
    );
    // How GitHub runs a step that doesn't name a shell.
    const { status, stdout } = spawnSync("bash", ["-e", "-c", step.run], {
      env: { ...env, PATH: `${directory}${delimiter}${process.env.PATH}` },
      encoding: "utf8",
    });
    const calls = readFileSync(log, "utf8").trim().split("\n");
    return { status, stdout, calls };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("the production deploy's database step", () => {
  it("migrates only production when there's no practice database", () => {
    expect(migrate({ DEV_URL: "", PROD_URL: "prod" })).toEqual({
      status: 0,
      stdout: "Migrating and stamping production.\n",
      calls: ["prod db:migrate", "prod db:stamp production"],
    });
  });

  it("migrates the practice database first, and leaves production alone when that fails", () => {
    const both = { DEV_URL: "dev", PROD_URL: "prod" };
    expect(migrate(both).calls).toEqual([
      "dev db:migrate",
      "dev db:stamp dev",
      "prod db:migrate",
      "prod db:stamp production",
    ]);
    const failed = migrate(both, "dev");
    expect(failed).toEqual({
      status: 1,
      stdout: "Migrating and stamping dev.\n",
      calls: ["dev db:migrate"],
    });
  });
});
