// The live eval's workflow and its key check. The repository is public, so what matters is that a
// key can't leave the runner: only two steps hold one, one folder is uploaded, the check has read
// all of that folder first, and a hit uploads nothing. The keys here are put together as the tests
// run, so no key-shaped text is committed.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { checkUpload } from "../scripts/upload-io";
import { QUICK_EFFORTS, QUICK_MODELS, QUICK_REPEATS, quickProvider } from "../src/quick";

const TEXT = readFileSync(
  new URL("../../../.github/workflows/eval-live.yml", import.meta.url),
  "utf8",
);

interface Step {
  readonly name?: string;
  readonly id?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly if?: string;
  readonly env?: Record<string, string>;
  readonly with?: Record<string, unknown>;
}
interface Input {
  readonly type: string;
  readonly default: unknown;
}
interface Job {
  readonly if: string;
  readonly environment: string;
  readonly env: Record<string, string>;
  readonly steps: readonly Step[];
}
const workflow = parse(TEXT) as {
  readonly on: { readonly workflow_dispatch: { readonly inputs: Record<string, Input> } };
  readonly permissions: Record<string, string>;
  readonly jobs: Record<"live" | "quick", Job>;
};
const { live, quick } = workflow.jobs;
const at = (id: string) => live.steps.findIndex((step) => step.id === id);

describe("the eval-live workflow", () => {
  it("starts by hand only, once allowed, and can only read the repository", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(Object.keys(workflow.jobs)).toEqual(["live", "quick"]);
    expect(live.if).toBe("vars.EVAL_LIVE_ENABLED == 'true' && !inputs.quick");
    expect(quick.if).toBe("vars.EVAL_LIVE_ENABLED == 'true' && inputs.quick");
    for (const job of [live, quick]) expect(job.environment).toBe("eval-live");
    expect(workflow.permissions).toEqual({ contents: "read" });
  });

  it("chooses the account unless told not to", () => {
    expect(workflow.on.workflow_dispatch.inputs.account).toMatchObject({
      type: "boolean",
      default: true,
    });
    expect(live.env.EVAL_LIVE_ACCOUNT).toBe(`\${{ inputs.account && '1' || '0' }}`);
  });

  it("gives its keys to the run and the key check, and to nothing else", () => {
    expect(JSON.stringify(live.env)).not.toContain("secrets.");
    const keyed = live.steps.filter((step) => JSON.stringify(step).includes("secrets."));
    expect(keyed.map((step) => step.id)).toEqual(["live", "keycheck"]);
    // The check has to know every key the run had.
    const secrets = (step: Step | undefined) =>
      Object.entries(step?.env ?? {}).filter(([, value]) => value.includes("secrets."));
    expect(secrets(keyed[0])).toHaveLength(4);
    expect(secrets(keyed[1])).toEqual(secrets(keyed[0]));
    for (const step of live.steps) expect(step.run ?? "").not.toContain("secrets.");
    // Nothing checks what the run's own step would write to the job summary, so it can't.
    expect(keyed[0]?.run).toMatch(/^env -u GITHUB_STEP_SUMMARY /);
  });

  it("uploads one folder, after the check has read it, and only if it passed", () => {
    const uploads = live.steps.filter((step) => step.uses?.startsWith("actions/upload-artifact@"));
    expect(uploads).toHaveLength(1);
    const [upload] = uploads;
    const check = live.steps[at("keycheck")];
    expect(upload?.with?.path).toBe(check?.env?.OUT);
    expect(check?.run).toContain('eval:check-upload "$OUT"');
    expect(upload?.if).toBe(`\${{ !cancelled() && steps.keycheck.outcome == 'success' }}`);
    // Nothing runs between the check and the upload, so nothing can add a file.
    expect(live.steps.indexOf(upload as Step)).toBe(at("keycheck") + 1);
    expect(at("report")).toBe(at("keycheck") - 1);
    expect(check?.run).not.toContain("|| true");
    // The report's summary goes through the check, never straight to the job's.
    expect(live.steps[at("report")]?.run).not.toContain("GITHUB_STEP_SUMMARY");
    expect(check?.run).toContain('--publish "$OUT/summary.md" --summary "$GITHUB_STEP_SUMMARY"');
  });
});

describe("the quick check's job", () => {
  const step = (id: string) => quick.steps.find((candidate) => candidate.id === id);

  it("is off unless ticked, and offers the models the check knows", () => {
    const { inputs } = workflow.on.workflow_dispatch;
    expect(inputs.quick).toMatchObject({ type: "boolean", default: false });
    expect(inputs.model).toMatchObject({ type: "choice", options: QUICK_MODELS });
    expect(inputs.model?.default).toBe(QUICK_MODELS[0]);
    expect(inputs.effort).toMatchObject({ type: "choice", options: QUICK_EFFORTS, default: "low" });
    const repeats = QUICK_REPEATS.map(String);
    expect(inputs.repeat).toMatchObject({ type: "choice", options: repeats, default: "1" });
    expect(inputs.rules).toMatchObject({ type: "string", default: "" });
  });

  it("has a budget guard before the key, and gives the model's key to the run and its check only", () => {
    const keyed = quick.steps.filter((one) => JSON.stringify(one).includes("secrets."));
    expect(keyed.map((one) => one.id)).toEqual(["live", "keycheck"]);
    for (const one of keyed) {
      // One key or the other, by the model's name; the check looks for the one the run had.
      expect(one.env).toMatchObject({
        EVAL_ANTHROPIC_KEY: `\${{ startsWith(inputs.model, 'claude-') && secrets.EVAL_ANTHROPIC_KEY || '' }}`,
        EVAL_GROQ_KEY: `\${{ !startsWith(inputs.model, 'claude-') && secrets.EVAL_GROQ_KEY || '' }}`,
      });
      expect(JSON.stringify(one).match(/secrets\.\w+/g)).toHaveLength(2);
      expect(one.run).not.toContain("secrets.");
    }
    for (const model of QUICK_MODELS) {
      expect(model.startsWith("claude-")).toBe(quickProvider(model) === "anthropic");
    }
    expect(JSON.stringify(quick.env)).not.toContain("secrets.");
    expect(step("live")?.run).toMatch(/^env -u GITHUB_STEP_SUMMARY /);
    const guard = quick.steps.findIndex((one) => one.run?.includes("--estimate"));
    expect(guard).toBe(quick.steps.indexOf(keyed[0] as Step) - 1);
    for (const one of [quick.steps[guard], keyed[0]]) {
      expect(one?.run).toContain(
        '--budget "$BUDGET" --model "$MODEL" --effort "$EFFORT" --scripts "$SCRIPTS" --repeat "$REPEAT" --rules "$RULES"',
      );
    }
  });

  it("uploads the one folder its check has read, straight after it passed", () => {
    const check = step("keycheck") as Step;
    const upload = quick.steps[quick.steps.indexOf(check) + 1];
    expect(quick.steps.at(-1)).toBe(upload);
    expect(upload?.uses).toMatch(/^actions\/upload-artifact@/);
    expect(upload?.with?.path).toBe(check.env?.OUT);
    expect(step("live")?.env?.OUT).toBe(check.env?.OUT);
    expect(upload?.if).toBe(`\${{ !cancelled() && steps.keycheck.outcome == 'success' }}`);
    expect(check.run).toContain('--publish "$OUT/summary.md" --summary "$GITHUB_STEP_SUMMARY"');
  });
});

describe("the key check", () => {
  const PACKAGE = fileURLToPath(new URL("..", import.meta.url));
  const key = `gsk_${"Zq7".repeat(16)}`;
  const other = "4d".repeat(20);
  let root = "";
  let folder = "";

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "check-upload-"));
    folder = path.join(root, "eval");
    mkdirSync(path.join(folder, "inner"), { recursive: true });
    writeFileSync(path.join(folder, "live-report.json"), '{"results":[]}\n');
    writeFileSync(path.join(folder, "summary.md"), "### Live eval\n");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("passes clean files, reading them for every key that's set", () => {
    const env = { EVAL_GROQ_KEY: key, EVAL_DEEPGRAM_KEY: other, EVAL_ANTHROPIC_KEY: "" };
    expect(checkUpload(folder, env)).toEqual({
      files: ["live-report.json", "summary.md"],
      keys: 2,
      hits: [],
    });
  });

  it.each([
    ["the report", "live-report.json", `{"problems":["Bearer KEY refused"]}`],
    ["the summary", "summary.md", "| d001 | KEY |"],
    ["a draft baseline", "live-2026-12-22.json", "KEY"],
    ["a folder inside, in a file that isn't text", "inner/log.bin", "\u0000\u0001KEY\u0000"],
  ])("finds a key in %s", (_where, file, content) => {
    writeFileSync(path.join(folder, file), content.replace("KEY", key));
    // Saved as a secret with the line break it was pasted with.
    const env = { EVAL_GROQ_KEY: `${key}\n`, EVAL_DEEPGRAM_KEY: other };
    expect(checkUpload(folder, env).hits).toEqual([`EVAL_GROQ_KEY is in ${file}`]);
  });

  it("finds a key in a file's name, and doesn't repeat the name", () => {
    writeFileSync(path.join(folder, `${key}.txt`), other);
    const { hits } = checkUpload(folder, { EVAL_GROQ_KEY: key, EVAL_DEEPGRAM_KEY: other });
    expect(hits).toHaveLength(2);
    expect(hits.join()).toMatch(/EVAL_GROQ_KEY is in the name of file \d/);
    expect(hits.join()).not.toContain(key);
  });

  it("refuses to pass files it has no key to read for", () => {
    expect(() => checkUpload(folder, { EVAL_GROQ_KEY: " " })).toThrow(/No EVAL_\*_KEY is set/);
  });

  it("exits 1 on a hit without printing it, and publishes the summary only when clean", () => {
    const summary = path.join(root, "job-summary.md");
    writeFileSync(summary, "### Budget\n");
    const check = () => {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !/^EVAL_|^INIT_CWD$/.test(name)),
      );
      const report = path.join(folder, "summary.md");
      const { status, stdout, stderr } = spawnSync(
        process.execPath,
        ["--import", "tsx", "scripts/check-upload.ts", folder, "--publish", report].concat(
          "--summary",
          summary,
        ),
        { cwd: PACKAGE, env: { ...env, EVAL_GROQ_KEY: key }, encoding: "utf8" },
      );
      return { status, output: stdout + stderr, summary: readFileSync(summary, "utf8") };
    };
    const inner = path.join(folder, "inner/notes.txt");
    writeFileSync(inner, `secret line ${key}`);
    const hit = check();
    expect(hit.status).toBe(1);
    expect(hit.output).toContain("EVAL_GROQ_KEY is in inner/notes.txt");
    expect(hit.output).not.toContain(key);
    expect(hit.output).not.toContain("secret line");
    expect(hit.summary).toBe("### Budget\n");
    rmSync(inner);
    const clean = check();
    expect(clean.output).toContain("Checked 2 files for 1 key: none holds one.");
    expect(clean.status).toBe(0);
    expect(clean.summary).toBe("### Budget\n### Live eval\n\n");
  }, 60_000);
});
