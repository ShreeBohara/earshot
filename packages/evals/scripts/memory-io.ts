// The memory reader eval's files on disk, for its scripts and tests: the fixture, the synthetic
// cassettes and their labels, and a recorded run's cassettes.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { CassetteFile } from "@earshot/agent/testing";
import type { LlmProvider } from "@earshot/core";
import { EVAL_PROVIDERS } from "../src/generate";
import { readFixture } from "../src/memory";
import { type MemoryFixture, MemoryLabels } from "../src/memory/model";

export const MEMORY_DIR = new URL("../cassettes/memory/", import.meta.url);
export const MEMORY_LABELS_FILE = new URL("seeded.json", MEMORY_DIR);
/** v1, the frozen development set (ADR 0055). */
export const MEMORY_FIXTURE = new URL("../memory/independent.v1.json", import.meta.url);
/** Where the scripts write candidate files and summaries by default: out/ is ignored by git. */
export const MEMORY_OUT_DIR = new URL("../out/", import.meta.url);

export function memoryCassetteUrl(provider: LlmProvider): URL {
  return new URL(`${provider}.json`, MEMORY_DIR);
}

export function readMemoryFixture(file: string | URL = MEMORY_FIXTURE): MemoryFixture {
  return readFixture(JSON.parse(readFileSync(file, "utf8")));
}

export function readMemoryLabels(): MemoryLabels {
  return MemoryLabels.parse(JSON.parse(readFileSync(MEMORY_LABELS_FILE, "utf8")));
}

/** A recorded run's file for a provider: `<dir>/<provider>.json`. */
export function recordedCassettePath(dir: string, provider: LlmProvider): string {
  return path.join(dir, `${provider}.json`);
}

/** The synthetic cassettes, or a recorded run's from `dir` (each provider whose file exists). */
export function readMemoryCassettes(dir?: string): Partial<Record<LlmProvider, CassetteFile>> {
  const files: Partial<Record<LlmProvider, CassetteFile>> = {};
  for (const provider of EVAL_PROVIDERS) {
    const file = dir ? recordedCassettePath(dir, provider) : memoryCassetteUrl(provider);
    if (!existsSync(file)) continue;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as CassetteFile;
    if (parsed.provider !== provider) throw new Error(`${String(file)} is ${parsed.provider}'s`);
    files[provider] = parsed;
  }
  return files;
}
