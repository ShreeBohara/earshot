import { readFileSync } from "node:fs";
import { readFixture } from "../src/memory";
import { scoreRetrieval } from "../src/memory/retrieval";
import { flag, parseArgs, run, userPath } from "./args";

run(() => {
  const parsed = parseArgs(process.argv.slice(2));
  const path = flag(parsed, "fixture");
  if (parsed.positionals.length || parsed.flags.size !== 1 || !path || path.startsWith("--")) {
    throw new Error("Usage: eval-memory-retrieval.ts --fixture path");
  }
  const fixture = readFixture(JSON.parse(readFileSync(userPath(path), "utf8")));
  const { answerable, lexicalTop1, lexicalTop3, newestTop3 } = scoreRetrieval(fixture);
  console.log(
    `Coverage of at least one complete evidence set across ${answerable} answerable questions:`,
  );
  console.log(`BM25 top 1: ${lexicalTop1}/${answerable}`);
  console.log(`BM25 top 3: ${lexicalTop3}/${answerable}`);
  console.log(`Newest 3 eligible turns: ${newestTop3}/${answerable}`);
});
