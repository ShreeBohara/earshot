import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DeployConfigError, need, stagePreviewDatabase } from "./deploy-config";

/** Read only the two URLs from an Actions command file. Discard every other action output. */
export function previewUrls(contents: string) {
  const lines = contents.split(/\r?\n/);
  const urls = new Map<string, string>();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i++] ?? "";
    if (line === "") continue;
    const heredoc = /^([a-z_]+)<<([a-zA-Z0-9_-]+)$/.exec(line);
    const inline = /^([a-z_]+)=(.*)$/.exec(line);
    let name: string;
    let value: string;
    if (heredoc?.[1] && heredoc[2]) {
      name = heredoc[1];
      const end = lines.indexOf(heredoc[2], i);
      need(end !== -1, "private Neon output format");
      value = lines.slice(i, end).join("\n");
      i = end + 1;
    } else {
      need(inline?.[1] && inline[2] !== undefined, "private Neon output format");
      name = inline[1];
      value = inline[2];
    }
    if (name === "db_url" || name === "db_url_pooled") {
      need(!urls.has(name) && value && !/[\r\n]/.test(value), "private Neon database outputs");
      urls.set(name, value);
    }
  }
  const direct = urls.get("db_url");
  const pooled = urls.get("db_url_pooled");
  need(direct && pooled, "private Neon database outputs");
  return { direct, pooled };
}

export function stageNeonPreview(directory: string) {
  const file = join(directory, "neon-output");
  try {
    const { direct, pooled } = previewUrls(readFileSync(file, "utf8"));
    stagePreviewDatabase(directory, direct, pooled);
  } finally {
    rmSync(file, { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const directory = process.argv[2];
    need(directory, "preview staging directory");
    stageNeonPreview(directory);
    console.log("Preview database settings validated for both Workers.");
  } catch (error) {
    console.error(
      error instanceof DeployConfigError ? error.message : "Preview database preparation failed.",
    );
    process.exitCode = 1;
  }
}
