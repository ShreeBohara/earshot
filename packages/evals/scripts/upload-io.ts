// Reads a folder for the live eval's keys before anything in it leaves the runner
// (check-upload.ts). A hit names the variable and the file, never the value or the line.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const KEY_VARIABLE = /^EVAL_[A-Z0-9_]+_KEY$/;

export interface UploadCheck {
  /** Every file in the folder, by its path from there. */
  readonly files: readonly string[];
  /** How many keys they were read for. */
  readonly keys: number;
  /** Where a key was found, in words safe to print. */
  readonly hits: readonly string[];
}

/** Every file under `folder`, by path from it, links followed as the upload follows them. */
function filesIn(folder: string): string[] {
  return readdirSync(folder)
    .flatMap((name) => {
      const at = path.join(folder, name);
      return statSync(at).isDirectory()
        ? filesIn(at).map((inner) => path.join(name, inner))
        : [name];
    })
    .sort();
}

/** Reads every file in `folder` for each EVAL_*_KEY in `env`; throws when `env` has none. */
export function checkUpload(folder: string, env: NodeJS.ProcessEnv): UploadCheck {
  // Trimmed, as the keys page saves them: a pasted line break would hide a key that's there.
  const keys = Object.entries(env).flatMap(([name, value]) =>
    KEY_VARIABLE.test(name) && value?.trim() ? [{ name, bytes: Buffer.from(value.trim()) }] : [],
  );
  if (keys.length === 0) {
    throw new Error("No EVAL_*_KEY is set, so there's nothing to check the files against.");
  }
  const files = filesIn(folder);
  const hits = files.flatMap((file, index) => {
    const name = Buffer.from(file);
    const content = readFileSync(path.join(folder, file));
    // A name with a key in it can't be printed either.
    const shown = keys.some((key) => name.includes(key.bytes)) ? `file ${index + 1}` : file;
    return keys.flatMap((key) => [
      ...(name.includes(key.bytes) ? [`${key.name} is in the name of ${shown}`] : []),
      ...(content.includes(key.bytes) ? [`${key.name} is in ${shown}`] : []),
    ]);
  });
  return { files, keys: keys.length, hits };
}
