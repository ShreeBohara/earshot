// Share one checkout-local capability between Wrangler and the zero-setup PGlite owner.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, linkSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const edge = fileURLToPath(new URL("../apps/edge/", import.meta.url));
const file = fileURLToPath(new URL("../apps/web/.data/dev-flush.env", import.meta.url));
mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
if (!existsSync(file)) {
  const temporary = `${file}.${randomBytes(12).toString("hex")}`;
  writeFileSync(temporary, `EARSHOT_DEV_FLUSH_SECRET=${randomBytes(32).toString("hex")}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  try {
    linkSync(temporary, file);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  } finally {
    unlinkSync(temporary);
  }
}
const vars = existsSync(join(edge, ".dev.vars"))
  ? [".dev.vars"]
  : [".env", ".env.local"].filter((name) => existsSync(join(edge, name)));
const wrangler = join(edge, "node_modules/wrangler/bin/wrangler.js");
const child = spawn(
  process.execPath,
  [
    wrangler,
    "dev",
    ...process.argv.slice(2),
    ...vars.flatMap((name) => ["--env-file", name]),
    "--env-file",
    file,
  ],
  { cwd: edge, stdio: "inherit", env: process.env },
);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => child.kill(signal));
child.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal === "SIGINT" ? 130 : 1);
});
