// The sample account histories, `accounts.v1` (Phase 7 WP3): their name, the accounts they cover,
// and the shape of their manifest. Pure: the builder (build.ts), its script, the tests, and the web
// app's sample list share it.
import { z } from "zod";

/** The set's name, in its manifest. */
export const ACCOUNTS_SET = "accounts.v1";
/** The provider whose offline cassettes the set's logs and recaps come from, as pilot.v1's do. */
export const ACCOUNTS_PROVIDER = "anthropic";
/**
 * The demo CRM's companies the set follows, each with five or six debriefs over three months of the
 * scripts' own call times: Atlas Freight, Acme Dynamics, Globelex Systems, and Summit Ridge Medical.
 */
export const ACCOUNTS = ["co_005", "co_011", "co_027", "co_045"] as const;
/** Every session's ids: UUIDv7-shaped, one block per session, apart from pilot.v1's `01a1c6e9`. */
export const ACCOUNTS_ID_PREFIX = "01a1c6ea";

export const ACCOUNTS_MANIFEST_FORMAT = 1;

const Timestamp = z.iso.datetime({ offset: true });
const Hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const ScriptId = z.string().regex(/^d\d{3}$/);
const CompanyId = z.enum(ACCOUNTS);

/** One debrief's log in the set. */
export const AccountsSession = z.strictObject({
  /** The debrief it was run from; its file is `<script>.jsonl`, beside the manifest. */
  script: ScriptId,
  file: z.string().regex(/^d\d{3}\.jsonl$/),
  /** SHA-256 of the file's bytes. */
  sha256: Hex64,
  /** The session id inside the log. */
  sessionId: z.uuid(),
  /** The account it was recorded on: the script's open account, which the importer sets. */
  focusEntityId: CompanyId,
  /** The call time its relative dates resolve against, and the rep's time zone. */
  callTime: Timestamp,
  timeZone: z.string().min(1),
  turns: z.int().positive(),
  proposals: z.int().nonnegative(),
  /** Whether the recap's replay wrote one, and how many sentences its checks kept. */
  recap: z.strictObject({
    outcome: z.enum(["created", "failed", "skipped"]),
    sentences: z.int().nonnegative(),
  }),
});
export type AccountsSession = z.infer<typeof AccountsSession>;

export const AccountsManifest = z.strictObject({
  format: z.literal(ACCOUNTS_MANIFEST_FORMAT),
  set: z.literal(ACCOUNTS_SET),
  provider: z.literal(ACCOUNTS_PROVIDER),
  /** What the set was built from: the 200 scripts' files and both cassettes, by SHA-256. */
  built: z.strictObject({
    scriptsSha256: Hex64,
    understandingCassetteSha256: Hex64,
    recapCassetteSha256: Hex64,
  }),
  /** The accounts, in `ACCOUNTS` order, each with how many debriefs it has and over what time. */
  accounts: z
    .array(
      z.strictObject({
        id: CompanyId,
        name: z.string().min(1),
        debriefs: z.int().min(3),
        firstCall: Timestamp,
        lastCall: Timestamp,
      }),
    )
    .length(ACCOUNTS.length),
  /** Every debrief, oldest call first. */
  sessions: z.array(AccountsSession).min(1),
  /** SHA-256 of this file's text without this line (`setSha256`). */
  sha256: Hex64,
});
export type AccountsManifest = z.infer<typeof AccountsManifest>;
