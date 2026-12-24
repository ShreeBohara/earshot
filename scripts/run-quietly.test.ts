import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { publicOutput } from "./run-quietly";

const PASSWORD = "made/up+Passw0rd";
const ADDRESS = `postgresql://owner:${encodeURIComponent(PASSWORD)}@ep-made-up.example.test/neondb?sslmode=require`;
const TOKEN = "made-up-token-0123456789abcdef";
const PRIVATE = "bWFkZS11cC1wcml2YXRlLXBhcnQtb2YtYS1rZXk";
const SETTINGS = {
  DATABASE_URL: ADDRESS,
  CLOUDFLARE_API_TOKEN: TOKEN,
  EARSHOT_AUDIT_SIGNING_KEY: `{"kty":"OKP","crv":"Ed25519","d":"${PRIVATE}","x":"public-part","kid":"k1"}`,
  DEPLOY_ENV: "production",
};

describe("publicOutput", () => {
  it("keeps the reason, and blanks out every setting in it, whole or in part", () => {
    const text = publicOutput(
      [
        "\u001b[31m✘ [ERROR]\u001b[0m Authentication error [code: 10000]",
        `connecting to ${ADDRESS}`,
        "connecting to postgres://someone:else@another-host.example.test/db",
        `user owner, password ${PASSWORD} (${encodeURIComponent(PASSWORD)}), host ep-made-up.example.test`,
        `Bearer ${TOKEN}, key ${PRIVATE}, in production`,
      ].join("\n"),
      SETTINGS,
    );
    expect(text).toBe(
      [
        "✘ [ERROR] Authentication error [code: 10000]",
        "connecting to [REDACTED]",
        "connecting to [REDACTED]",
        "user owner, password [REDACTED] ([REDACTED]), host [REDACTED]",
        "Bearer [REDACTED], key [REDACTED], in production",
      ].join("\n"),
    );
  });

  it("blanks out email addresses, which wrangler prints when a token isn't allowed something", () => {
    const path = "node_modules/.pnpm/wrangler@4.161.0_@types+node@26.6.6/wrangler-dist/cli.js:1:2";
    expect(
      publicOutput(
        `associated with the email ana.b+c@mail.acme.example.\n│ B@c.de's Account │\nat ${path}`,
        SETTINGS,
      ),
    ).toBe(`associated with the email [REDACTED].\n│ [REDACTED]'s Account │\nat ${path}`);
  });

  it.each([
    ["cut short", TOKEN.slice(0, 12)],
    ["broken over two lines", `${TOKEN.slice(0, 15)}\n${TOKEN.slice(15)}`],
    ["written another way", PASSWORD.replace("/", "\\/")],
    ["a signing key's", PRIVATE.slice(5, 20)],
  ])("shows nothing when a part of a credential is left: %s", (_, left) => {
    expect(publicOutput(`something failed near ${left}`, SETTINGS)).toBeNull();
  });

  it("shows both ends of a long output", () => {
    const lines = Array.from({ length: 500 }, (_, i) => `line ${i}`);
    const shown = [...lines.slice(0, 40), "(420 more lines)", ...lines.slice(-40)];
    expect(publicOutput(`${lines.join("\n")}\n`, SETTINGS)).toBe(shown.join("\n"));
    expect(publicOutput(lines.slice(0, 80).join("\n"), SETTINGS)).not.toContain("more lines");
  });

  it("copes with settings that can't be read", () => {
    const odd = { DATABASE_URL: "postgres://a:50%off@host.example.test/db", A_KEY: "{", B_KEY: "" };
    expect(publicOutput("password 50%off, key {", odd)).toBe("password [REDACTED], key [REDACTED]");
  });
});

describe("a deploy command", () => {
  let temp: string;
  beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), "earshot-quietly-"));
  });
  afterEach(() => rmSync(temp, { recursive: true, force: true }));

  function run(script: string) {
    return spawnSync(
      process.execPath,
      ["--import", "tsx", "run-quietly.ts", "apps/edge", process.execPath, "-e", script],
      {
        cwd: fileURLToPath(new URL(".", import.meta.url)),
        encoding: "utf8",
        env: { PATH: process.env.PATH, RUNNER_TEMP: temp, CLOUDFLARE_API_TOKEN: TOKEN },
      },
    );
  }

  it("prints nothing when it works", () => {
    const result = run(`console.log("uploaded", process.cwd()); console.error("a warning")`);
    expect(result).toMatchObject({ status: 0, stdout: "", stderr: "" });
  });

  it("runs in the folder it's given, and says why it failed without the staged settings", () => {
    mkdirSync(join(temp, "earshot-deploy"));
    writeFileSync(join(temp, "earshot-deploy", "web.json"), JSON.stringify(SETTINGS));
    const result = run(`
      console.log("::warning::in " + process.cwd().split("/").slice(-2).join("/"));
      console.error("refused: ${PRIVATE} ${TOKEN}");
      process.exit(3);
    `);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr.split("\n")).toEqual([
      "It failed (exit code 3).",
      "| ::warning::in apps/edge",
      "| refused: [REDACTED] [REDACTED]",
      "",
    ]);
  });

  it("says so when it shows nothing", () => {
    const result = run(`console.error("${TOKEN.slice(0, 20)}"); process.exit(1)`);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("isn't shown");
    expect(result.stderr).not.toContain(TOKEN.slice(0, 8));
  });
});

it("is how the workflows run every command that prints what Cloudflare or a database says", () => {
  const found = ["ci", "preview", "preview-cleanup"].map((name) => {
    const file = new URL(`../.github/workflows/${name}.yml`, import.meta.url);
    const { jobs } = parse(readFileSync(file, "utf8")) as {
      jobs: Record<string, { steps: { run?: string }[] }>;
    };
    const lines = Object.values(jobs)
      .flatMap((job) => job.steps)
      .flatMap((step) => (step.run ?? "").replaceAll("\\\n", " ").split("\n"));
    return lines.filter(
      (line) =>
        /\bexec (?:wrangler|opennextjs-cloudflare) |\bdb:(?:migrate|stamp)\b/.test(line) &&
        // Only asks whether a queue exists. Nothing it says is shown.
        !/ wrangler queues info .* > \/dev\/null 2>&1/.test(line),
    );
  });
  expect(found.map((lines) => lines.length)).toEqual([5, 5, 4]);
  for (const line of found.flat()) {
    expect(line).toMatch(/^\s*pnpm --silent run:quietly (?:apps|packages)\/\w+ +pnpm /);
    expect(line).not.toContain("/dev/null");
  }
});
