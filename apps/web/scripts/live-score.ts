// `pnpm live:score`: compares the live run's last finished debrief with its script
// (docs/live-run.md), prints the report, and saves it under apps/web/.data/live-run/ (gitignored).
//
// The database belongs to the running `next dev`, and PGlite can't be opened twice, so this reads a
// copy and deletes it afterwards. `--script d021` scores a debrief read from another script.
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import type { EventEnvelope } from "@earshot/core";
import { debrief } from "@earshot/evals";
import { LIVE_RUN_SCRIPT, liveRunMarkdown } from "@earshot/evals/live-run";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { vector } from "@electric-sql/pglite-pgvector";
import { LIVE_RUN_USER, PGLITE_DIR } from "./live-user";

/** Nothing to score yet: an answer, not a failure, so it ends without pnpm's error under it. */
class NothingYet extends Error {}

const DEMO_ID = /^demo:((?:co|ct|deal)_\d{3})$/;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { script: { type: "string", default: LIVE_RUN_SCRIPT } },
  });
  const script = debrief(values.script);
  if (!existsSync(PGLITE_DIR))
    throw new NothingYet("There's no debrief yet. Start Earshot and read the script first.");
  const copy = mkdtempSync(path.join(tmpdir(), "earshot-live-score-"));
  try {
    cpSync(PGLITE_DIR, copy, { recursive: true });
    const db = await PGlite.create({ dataDir: copy, extensions: { vector, pg_trgm } });
    const { rows: sessions } = await db.query<{
      id: string;
      workspace_id: string;
      started_at: Date;
      ended_at: Date | null;
      time_zone: string | null;
    }>(
      `select s.id, s.workspace_id, s.started_at, s.ended_at, s.time_zone
       from sessions s join "user" u on u.id = s.user_id
       where u.email = $1 order by s.started_at desc limit 1`,
      [LIVE_RUN_USER],
    );
    const [session] = sessions;
    if (!session)
      throw new NothingYet("There's no debrief yet. Read the script, then run this again.");
    if (!session.ended_at) {
      throw new NothingYet(
        "The last debrief isn't saved yet. End it (Esc), wait 20 seconds, try again.",
      );
    }
    const { rows: events } = await db.query<EventEnvelope>(
      "select id, seq, type, payload from session_events where session_id = $1 order by seq",
      [session.id],
    );
    const { rows: records } = await db.query<{ id: string; external_id: string }>(
      "select id, external_id from crm_entities where workspace_id = $1",
      [session.workspace_id],
    );
    await db.close();
    const targetIds = new Map(
      records.flatMap(({ id, external_id }) => {
        const demo = DEMO_ID.exec(external_id)?.[1];
        return demo ? [[id, demo] as const] : [];
      }),
    );
    const report = liveRunMarkdown(script, {
      events,
      targetIds,
      startedAt: session.started_at.toISOString(),
      timeZone: session.time_zone ?? "UTC",
    });
    const file = path.resolve(
      PGLITE_DIR,
      "../live-run",
      `${session.started_at.toISOString().slice(0, 16).replace(":", "")}-${script.id}.md`,
    );
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, report);
    console.log(`\n${report}\nSaved to ${file}\n`);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(`\n${error instanceof Error ? error.message : error}\n`);
  process.exit(error instanceof NothingYet ? 0 : 1);
});
