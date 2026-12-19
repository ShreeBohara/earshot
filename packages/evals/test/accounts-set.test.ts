// The sample account histories, accounts.v1 (Phase 7 WP3): the builder reproduces the committed
// files byte for byte; the set shares no debrief with pilot.v1; every log is what SessionDO writes
// (it replays and seals, with one recap whose evidence is the log's own turns) and uses only the
// set's ids; the debriefs run oldest first over the scripts' own call times; and the manifest's
// hash holds.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { defaultProjections, fromJsonl, replay } from "@earshot/events";
import { beforeAll, describe, expect, it } from "vitest";
import { pilotScripts } from "../scripts/pilot-io";
import { readRecapCassettes, recapCassetteUrl } from "../scripts/recap-io";
import {
  cassetteFileUrl,
  readErrorLabels,
  readUnderstandingCassettes,
  scriptsSha256,
} from "../scripts/understanding-io";
import { ACCOUNTS, ACCOUNTS_ID_PREFIX, AccountsManifest } from "../src/accounts";
import { type AccountsSet, accountScripts, buildAccountsSet } from "../src/accounts/build";
import { manifestText, setSha256 } from "../src/pilot";
import { ALL_DEBRIEFS } from "../src/understanding";

const DIR = new URL("../accounts/accounts.v1/", import.meta.url);
const read = (name: string) => readFileSync(new URL(name, DIR), "utf8");
const manifest = AccountsManifest.parse(JSON.parse(read("manifest.json")));
const fileSha256 = (url: URL) => createHash("sha256").update(readFileSync(url)).digest("hex");

describe("accounts.v1", () => {
  let built: AccountsSet;

  beforeAll(async () => {
    built = await buildAccountsSet({
      scripts: ALL_DEBRIEFS,
      understanding: readUnderstandingCassettes().anthropic,
      labels: readErrorLabels(),
      recap: readRecapCassettes().anthropic,
      exclude: pilotScripts(),
      hashes: {
        scriptsSha256: scriptsSha256(),
        understandingCassetteSha256: fileSha256(cassetteFileUrl("anthropic")),
        recapCassetteSha256: fileSha256(recapCassetteUrl("anthropic")),
      },
    });
  }, 120_000); // under a second here; CI's runners under turbo are far slower

  it("reproduces the committed accounts/accounts.v1 byte for byte (run `pnpm --filter @earshot/evals accounts:gen` after changing it)", () => {
    expect([...built.files.keys()].sort()).toEqual(readdirSync(DIR).sort());
    for (const [name, text] of built.files) expect(text, name).toBe(read(name));
  });

  it("holds every debrief opened on its four accounts and none pilot.v1 holds", () => {
    const pilot = pilotScripts();
    const scripts = manifest.sessions.map((session) => session.script);
    expect(scripts.filter((script) => pilot.has(script))).toEqual([]);
    expect(scripts).toEqual(accountScripts(ALL_DEBRIEFS, pilot).map((script) => script.id));
    expect(manifest.accounts.map((account) => account.id)).toEqual([...ACCOUNTS]);
    for (const account of manifest.accounts) {
      const own = manifest.sessions.filter((session) => session.focusEntityId === account.id);
      expect(own.length, account.id).toBeGreaterThanOrEqual(3);
      expect(account).toMatchObject({
        debriefs: own.length,
        firstCall: own[0]?.callTime,
        lastCall: own.at(-1)?.callTime,
      });
    }
  });

  it("runs oldest call first, over weeks of the scripts' own call times", () => {
    const times = manifest.sessions.map((session) => session.callTime);
    expect(times).toEqual([...times].sort());
    const first = Date.parse(times[0] ?? "");
    const last = Date.parse(times.at(-1) ?? "");
    expect(last - first).toBeGreaterThan(8 * 7 * 24 * 60 * 60 * 1000);
  });

  it("writes each log as SessionDO would: it replays and seals, and its recap quotes its own turns", () => {
    for (const session of manifest.sessions) {
      const text = read(session.file);
      expect(createHash("sha256").update(text).digest("hex"), session.file).toBe(session.sha256);
      const events = fromJsonl(text);
      const projections = replay(events, defaultProjections);
      expect(projections.session?.sealedAt, session.file).not.toBeNull();
      expect(events[0]?.sessionId).toBe(session.sessionId);
      expect(events[0]?.ts).toBe(session.callTime);
      expect(projections.proposals).toHaveLength(session.proposals);
      const types = events.map((event) => event.type);
      expect(types.at(-1)).toBe("session.sealed");
      expect(types.indexOf("recap.created")).toBeGreaterThan(types.indexOf("session.ended"));
      expect(types.filter((type) => type === "recap.created")).toHaveLength(1);
      const turns = new Set(
        events.flatMap((event) =>
          event.type === "utterance.final"
            ? [(event.payload as { utteranceId: string }).utteranceId]
            : [],
        ),
      );
      const recap = events.find((event) => event.type === "recap.created")?.payload as {
        sentences: { evidence: { utteranceId: string }[] }[];
      };
      expect(recap.sentences).toHaveLength(session.recap.sentences);
      for (const sentence of recap.sentences) {
        for (const evidence of sentence.evidence)
          expect(turns.has(evidence.utteranceId)).toBe(true);
      }
      // Every id the log names is the set's own, so no two sets (or two sessions) share one.
      const uuids =
        text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? [];
      expect(uuids.length).toBeGreaterThan(0);
      for (const id of uuids) expect(id.startsWith(`${ACCOUNTS_ID_PREFIX}-`), id).toBe(true);
    }
  });

  it("hashes the manifest as written", async () => {
    expect(await setSha256(JSON.parse(read("manifest.json")))).toBe(manifest.sha256);
    expect(manifestText(manifest)).toBe(read("manifest.json"));
  });
});
