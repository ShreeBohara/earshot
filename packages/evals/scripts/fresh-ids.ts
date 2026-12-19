// Gives fresh.v2's sources their session and utterance IDs (Phase 7 WP2), so the fixture can be
// regenerated:
//
//   pnpm --filter @earshot/evals exec tsx scripts/fresh-ids.ts [--check]
//
// Each ID is a UUID in the version 4 layout whose other bits come from SHA-256 of a fixed seed, the
// source's id and the field's name, so a source always gets the same two IDs, and no two IDs
// collide in practice. It rewrites only the ID values, in place, and leaves the rest of the file
// as it is. `--check` writes nothing and exits 1 if any ID differs from the generator's.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs, run } from "./args";

const FIXTURE = new URL("../memory/fresh.v2.json", import.meta.url);
const SEED = "earshot/memory/fresh.v2";

type Field = "sessionId" | "utteranceId";

function freshId(sourceId: string, field: Field): string {
  const bytes = createHash("sha256").update(`${SEED}\n${sourceId}\n${field}`).digest();
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x40, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

run(() => {
  const args = parseArgs(process.argv.slice(2), ["check"]);
  const raw = readFileSync(FIXTURE, "utf8");
  const { sources } = JSON.parse(raw) as { sources: { id: string }[] };
  const seen: Record<Field, number> = { sessionId: 0, utteranceId: 0 };
  const drift: string[] = [];
  // Sources come first in the file, each with one of each field, so the nth match of a field
  // belongs to the nth source. A quote inside a text value is escaped, so it can't match.
  const text = raw.replace(/"(sessionId|utteranceId)": "([^"]*)"/g, (_, field: Field, current) => {
    const source = sources[seen[field]++];
    if (!source) throw new Error(`More ${field} values than sources`);
    const id = freshId(source.id, field);
    if (current !== id) drift.push(`${source.id} ${field}`);
    return `"${field}": "${id}"`;
  });
  if (seen.sessionId !== sources.length || seen.utteranceId !== sources.length) {
    throw new Error("Every source needs exactly one sessionId and one utteranceId");
  }
  if (args.flags.has("check")) {
    if (drift.length > 0) throw new Error(`fresh.v2 IDs drifted:\n- ${drift.join("\n- ")}`);
    console.log(`fresh.v2's ${2 * sources.length} IDs match the generator.`);
    return;
  }
  writeFileSync(FIXTURE, text);
  console.log(`Wrote packages/evals/memory/fresh.v2.json: ${drift.length} IDs changed.`);
});
