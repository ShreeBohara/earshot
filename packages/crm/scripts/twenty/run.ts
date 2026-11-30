import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { bootstrapTwenty } from "./bootstrap.ts";
import { browserGate } from "./browser.ts";

async function availablePort(): Promise<number> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  await once(server, "close");
  if (address === null || typeof address === "string") {
    throw new Error("Could not allocate a loopback port for Twenty");
  }
  return address.port;
}

function localDockerContext(): string {
  // DOCKER_HOST can override the selected context. Select the inspected context explicitly.
  const context = execFileSync("docker", ["context", "show"], { encoding: "utf8" }).trim();
  const host = execFileSync(
    "docker",
    ["context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}"],
    { encoding: "utf8" },
  ).trim();
  if (!host.startsWith("unix:///")) throw new Error("Twenty conformance requires local Docker");
  return context;
}

async function run(): Promise<void> {
  const context = localDockerContext();
  const port = await availablePort();
  const origin = `http://127.0.0.1:${port}`;
  const project = `earshot-twenty-test-${randomBytes(8).toString("hex")}`;
  const composeFile = fileURLToPath(new URL("../../docker/twenty/compose.yml", import.meta.url));
  const packageDir = fileURLToPath(new URL("../../", import.meta.url));
  const databaseDir = fileURLToPath(new URL("../../../db/", import.meta.url));
  const vitest = fileURLToPath(new URL("../../node_modules/vitest/vitest.mjs", import.meta.url));
  const fixtureEnv = {
    ...process.env,
    ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    EARSHOT_TWENTY_PORT: String(port),
    // The focused suite makes hundreds of requests against one synthetic workspace.
    EARSHOT_TWENTY_RATE_LIMIT: "10000",
    EARSHOT_TWENTY_RATE_LIMIT_SHORT: "10000",
  };
  const composeArgs = [
    "--context",
    context,
    "compose",
    "--project-name",
    project,
    "--file",
    composeFile,
  ];
  let current: ChildProcess | undefined;
  let interrupted = false;
  const interrupt = () => {
    interrupted = true;
    current?.kill("SIGTERM");
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  async function child(
    cmd: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    cwd = packageDir,
  ): Promise<void> {
    current = spawn(cmd, args, { env, cwd, stdio: "inherit" });
    const [code] = await once(current, "close");
    current = undefined;
    if (code !== 0) throw new Error(`Local Twenty command exited with status ${code ?? "signal"}`);
  }
  try {
    await child(
      "docker",
      [...composeArgs, "up", "--detach", "--pull", "never", "--wait", "--wait-timeout", "240"],
      fixtureEnv,
    );
    const key = await bootstrapTwenty(origin);
    if (interrupted) throw new Error("Local Twenty conformance was interrupted");
    const testEnv = {
      ...process.env,
      EARSHOT_TWENTY_TEST_ORIGIN: origin,
      EARSHOT_TWENTY_TEST_KEY: key,
    };
    if (!process.argv.includes("--browser-only")) {
      await child(
        process.execPath,
        [vitest, "run", "test/live-twenty-conformance.test.ts"],
        testEnv,
      );
      for (const suite of ["live-twenty-approval", "live-twenty-chaos"]) {
        if (interrupted) throw new Error("Local Twenty verification was interrupted");
        await child(
          process.execPath,
          [vitest, "run", "--silent=false", `test/${suite}.test.ts`],
          testEnv,
          databaseDir,
        );
      }
    }
    if (interrupted) throw new Error("Local Twenty verification was interrupted");
    await browserGate(origin, key);
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    await child("docker", [...composeArgs, "down", "--volumes"], fixtureEnv);
  }
}

try {
  await run();
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? error.message : "Local Twenty conformance failed"}\n`,
  );
  process.exitCode = 1;
}
