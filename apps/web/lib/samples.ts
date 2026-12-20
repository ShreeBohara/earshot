// Sample debriefs (Phase 5 spec decision 17, WP3, WP7): sealed session logs that Settings → Data
// loads into the workspace with `importSessionLog`, so the inbox has proposals to review without a
// debrief. Bundled as strings (the *.jsonl rule in next.config.ts).
//
// "Load sample debriefs" loads pilot.v1's ten sessions (WP7): the review pilot's 40 cards, its four
// flagged and four silent wrong accounts included, so the inbox can be tried, and checked with a
// screen reader (WP16), on exactly what the pilot shows. WP3's two small debriefs stay for the
// inbox's end-to-end tests, development only: they hold a card in every tier in seven cards.
//
// "Load sample account histories" loads accounts.v1 (Phase 7 WP3): 21 debriefs on four of the demo
// CRM's companies over three months, each recorded on its company, so the account pages have
// history to show and the reader has turns to answer from.

import d001 from "@earshot/evals/accounts/accounts.v1/d001.jsonl";
import d004 from "@earshot/evals/accounts/accounts.v1/d004.jsonl";
import d009 from "@earshot/evals/accounts/accounts.v1/d009.jsonl";
import d030 from "@earshot/evals/accounts/accounts.v1/d030.jsonl";
import d033 from "@earshot/evals/accounts/accounts.v1/d033.jsonl";
import d034 from "@earshot/evals/accounts/accounts.v1/d034.jsonl";
import d048 from "@earshot/evals/accounts/accounts.v1/d048.jsonl";
import d093 from "@earshot/evals/accounts/accounts.v1/d093.jsonl";
import d105 from "@earshot/evals/accounts/accounts.v1/d105.jsonl";
import d112 from "@earshot/evals/accounts/accounts.v1/d112.jsonl";
import d138 from "@earshot/evals/accounts/accounts.v1/d138.jsonl";
import d160 from "@earshot/evals/accounts/accounts.v1/d160.jsonl";
import d162 from "@earshot/evals/accounts/accounts.v1/d162.jsonl";
import d171 from "@earshot/evals/accounts/accounts.v1/d171.jsonl";
import d173 from "@earshot/evals/accounts/accounts.v1/d173.jsonl";
import d174 from "@earshot/evals/accounts/accounts.v1/d174.jsonl";
import d178 from "@earshot/evals/accounts/accounts.v1/d178.jsonl";
import d188 from "@earshot/evals/accounts/accounts.v1/d188.jsonl";
import d190 from "@earshot/evals/accounts/accounts.v1/d190.jsonl";
import d196 from "@earshot/evals/accounts/accounts.v1/d196.jsonl";
import d198 from "@earshot/evals/accounts/accounts.v1/d198.jsonl";
import accountsManifest from "@earshot/evals/accounts/accounts.v1/manifest.json";
import s01 from "@earshot/evals/pilot/pilot.v1/s01.jsonl";
import s02 from "@earshot/evals/pilot/pilot.v1/s02.jsonl";
import s03 from "@earshot/evals/pilot/pilot.v1/s03.jsonl";
import s04 from "@earshot/evals/pilot/pilot.v1/s04.jsonl";
import s05 from "@earshot/evals/pilot/pilot.v1/s05.jsonl";
import s06 from "@earshot/evals/pilot/pilot.v1/s06.jsonl";
import s07 from "@earshot/evals/pilot/pilot.v1/s07.jsonl";
import s08 from "@earshot/evals/pilot/pilot.v1/s08.jsonl";
import s09 from "@earshot/evals/pilot/pilot.v1/s09.jsonl";
import s10 from "@earshot/evals/pilot/pilot.v1/s10.jsonl";
import acmeDynamics from "@earshot/events/fixtures/samples/acme-dynamics.jsonl";
import pierLogistics from "@earshot/events/fixtures/samples/pier-logistics.jsonl";
import zenythFinishing from "@earshot/events/fixtures/samples/zenyth-finishing.jsonl";

export interface SampleDebrief {
  readonly name: string;
  readonly jsonl: string;
}

/** pilot.v1's ten sessions, s01 to s10 (packages/evals/pilot/pilot.v1). */
export const SAMPLE_DEBRIEFS: readonly SampleDebrief[] = [
  { name: "pilot.v1 s01", jsonl: s01 },
  { name: "pilot.v1 s02", jsonl: s02 },
  { name: "pilot.v1 s03", jsonl: s03 },
  { name: "pilot.v1 s04", jsonl: s04 },
  { name: "pilot.v1 s05", jsonl: s05 },
  { name: "pilot.v1 s06", jsonl: s06 },
  { name: "pilot.v1 s07", jsonl: s07 },
  { name: "pilot.v1 s08", jsonl: s08 },
  { name: "pilot.v1 s09", jsonl: s09 },
  { name: "pilot.v1 s10", jsonl: s10 },
];

/**
 * Development only: WP3's two debriefs (packages/events/fixtures/samples), seven cards with one in
 * every tier, which the inbox's end-to-end tests review by name.
 */
export const TEST_DEBRIEFS: readonly SampleDebrief[] = [
  { name: "Acme Dynamics", jsonl: acmeDynamics },
  { name: "Pier Logistics", jsonl: pierLogistics },
];

/**
 * Development only (WP5): a debrief that ended but never sealed, loaded unsealed, so the inbox
 * shows "Finishing" without a flush, which zero-setup development doesn't run. The repair path
 * seals it once it's been finishing for 10 minutes and its Durable Object holds nothing.
 */
export const FINISHING_SAMPLE: SampleDebrief = {
  name: "Zenyth Packaging",
  jsonl: zenythFinishing,
};

const ACCOUNT_FILES: Readonly<Record<string, string>> = {
  "d001.jsonl": d001,
  "d004.jsonl": d004,
  "d009.jsonl": d009,
  "d030.jsonl": d030,
  "d033.jsonl": d033,
  "d034.jsonl": d034,
  "d048.jsonl": d048,
  "d093.jsonl": d093,
  "d105.jsonl": d105,
  "d112.jsonl": d112,
  "d138.jsonl": d138,
  "d160.jsonl": d160,
  "d162.jsonl": d162,
  "d171.jsonl": d171,
  "d173.jsonl": d173,
  "d174.jsonl": d174,
  "d178.jsonl": d178,
  "d188.jsonl": d188,
  "d190.jsonl": d190,
  "d196.jsonl": d196,
  "d198.jsonl": d198,
};

/** A debrief of the sample account histories, and the record it was recorded on (a dataset id). */
export interface AccountHistory extends SampleDebrief {
  readonly focus: string;
}

/** accounts.v1's debriefs (packages/evals/accounts/accounts.v1), oldest call first. */
export const ACCOUNT_HISTORIES: readonly AccountHistory[] = accountsManifest.sessions.map(
  (session) => {
    const jsonl = ACCOUNT_FILES[session.file];
    if (jsonl === undefined) throw new Error(`accounts.v1: ${session.file} isn't bundled`);
    return { name: `accounts.v1 ${session.script}`, jsonl, focus: session.focusEntityId };
  },
);
