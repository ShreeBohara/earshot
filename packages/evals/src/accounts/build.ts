// The sample account histories' builder (Phase 7 WP3): `accounts.v1`, every debrief the 200 scripts
// open on four of the demo CRM's companies (`ACCOUNTS`), as the sealed session logs SessionDO
// writes, so Settings → Data can load an account's history in one click and its page has months of
// debriefs to show and answer from. scripts/gen-accounts.ts writes it to accounts/accounts.v1/,
// and a test rebuilds it and fails on any byte of difference.
//
// - **The logs** come from the real pipeline on the committed cassettes, at $0: each script runs
//   through Phase 4's offline runner on the Anthropic understanding cassettes (`runScript`), and its
//   recap through the real recapper on the Anthropic recap cassettes (`runRecapScript`), so each
//   log is what SessionDO writes, recap included (../sessions/log.ts). Every id is rewritten per
//   session under `ACCOUNTS_ID_PREFIX`, and the clocks are the scripts' own call times, which the
//   cassettes are keyed on: the debriefs spread over the weeks the scripts give.
// - **What's left out:** any script pilot.v1 already holds (its hash is pre-registered, and a
//   workspace that loads both sets must not hold one debrief twice), so the set and pilot.v1 never
//   share a debrief. The scripts' own seeded understanding errors stay, as they do in pilot.v1:
//   an account's history has the odd wrong card a rep would catch in review.
// - **Nothing else:** no reviews and no CRM changes. What the CRM does with these debriefs comes
//   from reviewing them: an approval syncs to the demo CRM, and the account page says which debrief
//   each value came from.

import type { CassetteFile } from "@earshot/agent/testing";
import { companies } from "@earshot/demo-crm";
import { defaultProjections, fromJsonl, replay, toJsonl } from "@earshot/events";
import { manifestText, setSha256, sha256Hex } from "../pilot/set";
import { runRecapScript } from "../recap/eval";
import type { DebriefScript } from "../schema";
import { sessionContext } from "../session";
import { sessionDrafts, withSetIds } from "../sessions/log";
import type { ErrorLabels } from "../understanding/cassettes";
import { runScript } from "../understanding/run";
import {
  ACCOUNTS,
  ACCOUNTS_ID_PREFIX,
  ACCOUNTS_MANIFEST_FORMAT,
  ACCOUNTS_PROVIDER,
  ACCOUNTS_SET,
  type AccountsManifest,
  AccountsManifest as AccountsManifestSchema,
  type AccountsSession,
} from "./set";

export interface AccountsInputs {
  /** The 200 debriefs, d001–d200. */
  readonly scripts: readonly DebriefScript[];
  /** The understanding cassettes for the Anthropic adapter, and their seeded errors' labels. */
  readonly understanding: CassetteFile;
  readonly labels: ErrorLabels;
  /** The recap cassettes for the Anthropic adapter. */
  readonly recap: CassetteFile;
  /** Scripts another set holds (pilot.v1's), left out. */
  readonly exclude: ReadonlySet<string>;
  /** What the set was built from, for the manifest; the caller hashes the files on disk. */
  readonly hashes: AccountsManifest["built"];
}

export interface AccountsSet {
  /** File name → text: `<script>.jsonl` for each debrief, and `manifest.json`. */
  readonly files: ReadonlyMap<string, string>;
  readonly manifest: AccountsManifest;
}

/** A session's id block: UUIDv7-shaped, numbered in order of use. */
function accountsId(slot: number, n: number): string {
  return `${ACCOUNTS_ID_PREFIX}-${slot.toString(16).padStart(4, "0")}-7000-8000-${n.toString(16).padStart(12, "0")}`;
}

const isAccount = (id: string | null | undefined): id is (typeof ACCOUNTS)[number] =>
  (ACCOUNTS as readonly string[]).includes(id ?? "");

/** The scripts the set runs: every one opened on an account, oldest call first. */
export function accountScripts(
  scripts: readonly DebriefScript[],
  exclude: ReadonlySet<string>,
): DebriefScript[] {
  return scripts
    .filter((script) => isAccount(script.focusEntityId) && !exclude.has(script.id))
    .sort((a, b) => {
      const at = sessionContext(a).callTime.localeCompare(sessionContext(b).callTime);
      return at !== 0 ? at : a.id.localeCompare(b.id);
    });
}

/** Runs the accounts' debriefs and their recaps on the Anthropic cassettes, and writes the set. */
export async function buildAccountsSet(inputs: AccountsInputs): Promise<AccountsSet> {
  const chosen = accountScripts(inputs.scripts, inputs.exclude);
  const files = new Map<string, string>();
  const sessions: AccountsSession[] = [];
  let slot = 0;
  for (const script of chosen) {
    slot += 1;
    const cassette = inputs.understanding.cassettes[script.id];
    if (!cassette)
      throw new Error(`no ${ACCOUNTS_PROVIDER} understanding cassette for ${script.id}`);
    const recapCassette = inputs.recap.cassettes[script.id];
    if (!recapCassette) throw new Error(`no ${ACCOUNTS_PROVIDER} recap cassette for ${script.id}`);
    // Fixed clocks, so turn.completed's llmMs and the recap's latency are the same every run.
    const run = await runScript(ACCOUNTS_PROVIDER, script, cassette, inputs.labels, {
      now: () => 0,
    });
    const misses = run.turns.reduce((sum, turn) => sum + turn.misses, 0);
    if (misses > 0) throw new Error(`${script.id}: the understanding cassette missed ${misses}`);
    const recap = await runRecapScript(ACCOUNTS_PROVIDER, script, recapCassette);
    if (recap.misses > 0)
      throw new Error(`${script.id}: the recap cassette missed ${recap.misses}`);

    const n = slot;
    const { events } = withSetIds(sessionDrafts(run, { recap: recap.result }), (k) =>
      accountsId(n, k),
    );
    const text = toJsonl(events);
    // The log must read back, replay, and seal, as SessionDO's would.
    const projections = replay(fromJsonl(text), defaultProjections);
    const session = projections.session;
    if (!session || session.sealedAt === null)
      throw new Error(`${script.id}: the log doesn't seal`);
    const file = `${script.id}.jsonl`;
    files.set(file, text);
    const context = sessionContext(script);
    if (!isAccount(script.focusEntityId)) throw new Error(`${script.id}: no account`);
    sessions.push({
      script: script.id,
      file,
      sha256: await sha256Hex(text),
      sessionId: events[0]?.sessionId ?? accountsId(n, 0),
      focusEntityId: script.focusEntityId,
      callTime: context.callTime,
      timeZone: context.timeZone,
      turns: run.turns.length,
      proposals: projections.proposals.length,
      recap: {
        outcome: recap.result.recap.outcome,
        sentences: recap.result.recap.sentences.length,
      },
    });
  }

  const accounts = ACCOUNTS.map((id) => {
    const name = companies.find((company) => company.id === id)?.name;
    if (!name) throw new Error(`the demo CRM has no ${id}`);
    const own = sessions.filter((session) => session.focusEntityId === id);
    const [first, last] = [own[0], own.at(-1)];
    if (own.length < 3 || !first || !last) throw new Error(`${id} has ${own.length} debriefs`);
    return { id, name, debriefs: own.length, firstCall: first.callTime, lastCall: last.callTime };
  });
  const body = {
    format: ACCOUNTS_MANIFEST_FORMAT,
    set: ACCOUNTS_SET,
    provider: ACCOUNTS_PROVIDER,
    built: { ...inputs.hashes },
    accounts,
    sessions,
  } as const;
  const manifest = AccountsManifestSchema.parse({ ...body, sha256: await setSha256(body) });
  files.set("manifest.json", manifestText(manifest));
  return { files, manifest };
}

/** The set in a few lines, for the script's output. */
export function accountsSetMarkdown(manifest: AccountsManifest): string {
  const lines = [
    `${manifest.set}: ${manifest.sessions.length} debriefs, sha256 ${manifest.sha256}`,
  ];
  for (const account of manifest.accounts) {
    const own = manifest.sessions.filter((session) => session.focusEntityId === account.id);
    const proposals = own.reduce((sum, session) => sum + session.proposals, 0);
    const span = `${account.firstCall.slice(0, 10)} to ${account.lastCall.slice(0, 10)}`;
    lines.push(
      `- ${account.name} (${account.id}): ${account.debriefs} debriefs, ${span}, ${proposals} proposals`,
    );
  }
  return lines.join("\n");
}
