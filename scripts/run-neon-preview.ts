import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

// The pinned action writes database credentials as outputs. Our workflow gives it a private
// GITHUB_OUTPUT file. A direct Node invocation also needs the defaults a uses: step would apply.
const directory = process.argv[2];
if (!directory) throw new Error("Missing Neon action directory");
const action = parse(readFileSync(join(directory, "action.yml"), "utf8")) as {
  inputs: Record<string, { default?: string | number | boolean; required?: boolean }>;
  runs: { using: string; main: string };
};
const env = { ...process.env };
for (const [name, input] of Object.entries(action.inputs)) {
  const variable = `INPUT_${name.toUpperCase()}`;
  if (env[variable] === undefined && input.default !== undefined) {
    env[variable] = String(input.default);
  }
  if (input.required && !env[variable]) throw new Error(`Missing Neon action input: ${name}`);
}

if (action.runs.using !== `node${process.versions.node.split(".")[0]}`) {
  throw new Error("Neon action runtime does not match its manifest");
}
const child = spawnSync(process.execPath, [join(directory, action.runs.main)], {
  env,
  stdio: "ignore",
});
process.exitCode = child.status ?? 1;
