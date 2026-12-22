// The live eval's last check before anything leaves the runner. This repository is public, and
// GitHub hides secrets in logs but not in uploaded files or job summaries. So `eval-live` gathers
// everything it will upload in one folder, its summary included, and this reads every file there
// for each EVAL_*_KEY in the environment. One hit exits 1, and the workflow uploads nothing.
//
//   pnpm --filter @earshot/evals eval:check-upload <folder>
//     [--publish <folder>/summary.md --summary "$GITHUB_STEP_SUMMARY"]
//
// `--publish` adds a checked file to the job summary, only once every file has passed.
import { readFileSync } from "node:fs";
import path from "node:path";
import { appendSummary, flag, parseArgs, run, userPath } from "./args";
import { checkUpload } from "./upload-io";

run(() => {
  const args = parseArgs(process.argv.slice(2));
  const [given] = args.positionals;
  if (!given || args.positionals.length > 1) throw new Error("name exactly one folder");
  const folder = userPath(given);
  const { files, keys, hits } = checkUpload(folder, process.env);
  if (hits.length > 0) {
    throw new Error(
      `${hits.join("\n")}\nNothing is uploaded. Replace the key at its provider, then find how it got there.`,
    );
  }
  const publish = flag(args, "publish");
  if (publish) {
    const file = path.relative(folder, userPath(publish));
    // Only a file checked above. Missing, there's still a report worth uploading.
    if (files.includes(file)) {
      appendSummary(flag(args, "summary"), readFileSync(path.join(folder, file), "utf8"));
    } else console.log("There's no summary to publish.");
  }
  console.log(
    `Checked ${files.length} files for ${keys} key${keys === 1 ? "" : "s"}: none holds one.`,
  );
});
