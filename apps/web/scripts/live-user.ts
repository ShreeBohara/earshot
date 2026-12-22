// Shared by `pnpm live:start` and `pnpm live:score`: who the live run signs in as, and where
// `next dev` keeps its database.
import path from "node:path";

export const LIVE_RUN_USER = "live-run@earshot.example";
export const PGLITE_DIR = path.resolve(import.meta.dirname, "../.data/pglite");
