// @earshot/evals/accounts: the sample account histories' pure parts (Phase 7 WP3): the set's name,
// its accounts, and its manifest's shape, which the web app reads to load the set. The builder
// (build.ts) runs the debriefs through the agent, so it isn't exported here: scripts/gen-accounts.ts
// and the tests import it directly.
export {
  ACCOUNTS,
  ACCOUNTS_ID_PREFIX,
  ACCOUNTS_MANIFEST_FORMAT,
  ACCOUNTS_PROVIDER,
  ACCOUNTS_SET,
  AccountsManifest,
  AccountsSession,
} from "./set";
