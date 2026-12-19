// pilot.v1's committed manifest, for the sets built after it: the scripts it holds, which no
// other sample set may hold too.
import { readFileSync } from "node:fs";
import { PilotManifest } from "../src/pilot/set";

export const PILOT_MANIFEST = new URL("../pilot/pilot.v1/manifest.json", import.meta.url);

/** Every script pilot.v1 holds: its ten sessions' and its practice session's. */
export function pilotScripts(): Set<string> {
  const manifest = PilotManifest.parse(JSON.parse(readFileSync(PILOT_MANIFEST, "utf8")));
  return new Set([...manifest.sessions.map((session) => session.script), manifest.practice.script]);
}
