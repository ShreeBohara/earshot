import { readFileSync, writeFileSync } from "node:fs";
import { flag, parseArgs, run, userPath } from "./args";
import { buildTimelineCandidates } from "./timeline-candidates";

const fixturePath = new URL("../memory/timeline.v1.json", import.meta.url);

function writeCandidates(path: string, json: string): void {
  try {
    writeFileSync(path, json, { flag: "wx" });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      throw new Error(`Output already exists: ${path}`);
    }
    throw error;
  }
}

run(() => {
  const parsed = parseArgs(process.argv.slice(2));
  const invalidFlag = [...parsed.flags].some(
    ([name, value]) =>
      (name !== "input" && name !== "output") ||
      typeof value !== "string" ||
      !value ||
      value.startsWith("--"),
  );
  if (invalidFlag || parsed.positionals.length) {
    throw new Error("Usage: timeline:answer [--input path] [--output path]");
  }
  const input = flag(parsed, "input");
  const output = flag(parsed, "output");
  const path = input ? userPath(input) : fixturePath;
  const candidates = buildTimelineCandidates(JSON.parse(readFileSync(path, "utf8")));
  const json = `${JSON.stringify(candidates, null, 2)}\n`;
  if (output) writeCandidates(userPath(output), json);
  else process.stdout.write(json);
});
