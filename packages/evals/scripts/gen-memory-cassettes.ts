// Regenerates the memory reader eval's cassettes from v1's references (Phase 7 WP1; ADR 0057). Run
// it after changing the fixture, the generator, or @earshot/agent's memory prompt, tool schema, or
// request options:
//
//   pnpm --filter @earshot/evals memory:gen
//
// It writes cassettes/memory/<provider>.json (each question's oracle answer, then each seeded
// fault) and cassettes/memory/seeded.json (the faults and their labels), and makes no network
// request. A test regenerates them in memory and fails on drift.
import { mkdirSync, writeFileSync } from "node:fs";
import type { LlmProvider } from "@earshot/core";
import {
  generateMemoryCassettes,
  MEMORY_FAULT_KINDS,
  seedMemoryFaults,
  serializeMemoryLabels,
} from "../src/memory/model";
import { serializeCassetteFile } from "../src/understanding";
import { MEMORY_DIR, MEMORY_LABELS_FILE, memoryCassetteUrl, readMemoryFixture } from "./memory-io";

const fixture = readMemoryFixture();
const labels = seedMemoryFaults(fixture);
const files = await generateMemoryCassettes(fixture, labels);
mkdirSync(MEMORY_DIR, { recursive: true });
writeFileSync(MEMORY_LABELS_FILE, serializeMemoryLabels(labels));
for (const [provider, file] of Object.entries(files)) {
  writeFileSync(memoryCassetteUrl(provider as LlmProvider), serializeCassetteFile(file));
  console.log(`memory/${provider}: ${Object.keys(file.cassettes).length} cassettes`);
}
console.log(
  `seeded: ${MEMORY_FAULT_KINDS.map(
    (kind) =>
      `${labels.faults.filter((fault) => fault.fault === kind).length} ${kind} of ${labels.eligible[kind]}`,
  ).join(", ")}`,
);
