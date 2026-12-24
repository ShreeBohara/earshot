# Earshot beta hosting

Routine development and CI use local fixtures, cassettes and disposable Twenty at $0. Hosted preview, production deployment, and hosted CRM tests require the owner's explicit authorization. Keep the Cloudflare and Neon budgets within the approved hosting allowance. Before enabling hosted capture, verify the device-only AI-key boundary on the deployed revision and complete the release review. [Beta release gates](adr/0047-beta-sync-release-gates.md)

## Configure an authorized environment

Use protected GitHub environments named `production` and `preview` with the owner as a required reviewer. Restrict production to `main` and preview to reviewed, same-repository branches. Keep `EARSHOT_DEPLOY_PRODUCTION` and `EARSHOT_DEPLOY_PREVIEWS` unset until authorized. Set the relevant repository variable to `true` for the deployment window. Production runs on a push to `main` after its CI gates. Preview runs on an eligible pull-request event. When a window ends, remove the production opt-in, and set the preview one to `false`: that stops new previews and keeps their cleanup running.

| Setting | Where to configure it |
|---|---|
| `CLOUDFLARE_ACCOUNT_ID`, `CF_WORKERS_SUBDOMAIN` | Repository variables for the Cloudflare account and its workers.dev subdomain. |
| `CLOUDFLARE_API_TOKEN` | Environment secret. Start from Cloudflare's **Edit Cloudflare Workers** token template and add the permission **Account → Queues → Edit**. The template leaves Queues out, and a deploy creates the flush queues. [Token templates](https://developers.cloudflare.com/fundamentals/api/reference/template/) |
| `NEON_PROJECT_ID`, `NEON_API_KEY` | Preview project variable and environment secret. Use a project with a seed-only `dev` branch. The preview action uses the `neondb` database and `neondb_owner` role defaults. |
| `DATABASE_URL_PRODUCTION`, `DATABASE_URL_PRODUCTION_DIRECT` | Production environment secrets. Set the Worker URI and the matching direct migration URI. Both require PostgreSQL credentials and TLS. |
| `DATABASE_URL_DEV_DIRECT` | Optional production environment secret: the direct migration URI of the seed-only `dev` database that previews are copied from. Each production deploy keeps it up to date. Leave it out if you don't use previews. |
| `BETTER_AUTH_SECRET`, `EARSHOT_SESSION_TICKET_SECRET` | Environment secrets. Generate each independently with `openssl rand -base64 32`. Provide distinct values for production and preview. The ticket secret is installed on both Workers. |
| `EARSHOT_AUDIT_SIGNING_KEY` | Environment secret. In a private terminal, run `pnpm --filter @earshot/keys audit-key:new`. Store its private Ed25519 JWK in the secret and retain its public JWK for rotation. Both Workers use the same active key per environment. Generate a separate signer for preview. |
| `EARSHOT_CRM_MASTER_KEY` | Environment secret. Generate a separate 32-byte base64 value with `openssl rand -base64 32`. Use the same value on both Workers and a distinct value for each environment. |
| `EARSHOT_TWENTY_ORIGINS` | Environment secret used as a validated source for the same non-secret allowlist on both Workers. Supply comma-separated, canonical HTTPS origins without trailing slashes, ports, paths or credentials. Leave empty to disable Twenty for that environment. Use only an approved test Twenty origin in preview. |
| `HUBSPOT_USER_CLIENT_ID`, `HUBSPOT_USER_CLIENT_SECRET` | Optional environment variable and secret. Set both for the registered user-level HubSpot app. Register the exact web Worker callback URI. Its path is `/api/crm/hubspot/callback` on `earshot-web.<subdomain>.workers.dev` in production or `earshot-web-pr-N.<subdomain>.workers.dev` in preview. The workflow derives this URL and sets it with the pair on both Workers. Keep the pair unset when testing only Service Keys or Attio workspace tokens. |
| `EARSHOT_INVITED_EMAILS` | Environment secret, required for production. The email addresses that may create an account, separated by commas. Without a list nobody new gets in, so set it for a preview too if someone will test there. [Invite people](#invite-people) |
| `EMAIL_FROM`, `RESEND_API_KEY` | Sign-in sender variable and secret. Set both for magic links. Production needs these, or a GitHub or Google client. |
| `AUTH_GITHUB_CLIENT_ID` and `AUTH_GITHUB_CLIENT_SECRET`, or `AUTH_GOOGLE_CLIENT_ID` and `AUTH_GOOGLE_CLIENT_SECRET` | Production sign-in variables and secrets. Set both values for each provider you use. |
| `EARSHOT_AUDIT_RETIRED_KEYS` | Optional environment secret with the JSON array of retired **public** audit JWKs. Delivered to the web Worker for audit verification. |

The offline preflight checks format and completeness before any provider write. It imports the audit and CRM keys with the application validators, uses the same staged settings for both Workers, and rejects mismatched database endpoints. It cannot verify account access, permissions or live acceptance of the credentials. Preview checks out the PR head it stamps. Its launcher reads the pinned Neon action’s input defaults and entry point from its manifest, then runs it with a private output file for the database URIs. Only the private staging directory holds the generated URIs, and cleanup removes its files on success or failure. A command that migrates or deploys prints nothing when it works. When one fails, the log shows what it said, with the settings and any email address blanked out (`scripts/run-quietly.ts`).

Run the preflight tests without credentials or network access.

```sh
pnpm --filter @earshot/scripts test
```

## Invite people

Only the addresses in `EARSHOT_INVITED_EMAILS` can create an account on a hosted Earshot. Start with your own.

- **Write the address they'll sign in with.** For GitHub that's the public email on their profile, or their primary one if they show none. Capital letters don't matter. The provider must have verified the address.
- **To add someone,** change the environment secret and deploy again. To add them without waiting for a deploy, also run `pnpm --filter @earshot/web exec wrangler secret put EARSHOT_INVITED_EMAILS --name earshot-web` and paste the whole new list. Do both: the next deploy puts back whatever the environment secret says.
- **Taking an address off the list** stops it from creating an account. Someone who already has one can still sign in.
- **Someone who isn't on the list** can ask for a sign-in link like anyone else. When they open it, a page says that they aren't invited and points to the demo.
- **The deploy refuses** an empty list, an entry that isn't an email address, more than 5 KB (about 150 addresses), and `*`, which on a copy you deploy by hand lets anyone in. [Why it works this way](adr/0072-invite-only-accounts.md)

## Verify the authorized deploy

Record the exact revision and environment. Check that the deployment smoke confirms the database branch, the edge revision through the service binding, the session Durable Object, and `audit.signingKey = configured` on the web Worker. The templates give each preview a separate sync Workflow and flush queues. The smoke does not exercise the sync Workflow or prove that the edge Worker can sign.

Use synthetic data and the owner-approved sandbox checks to verify a held approval at each write surface, then export and verify its audit trail. Confirm a checkpoint from the edge flush and one from the web review path resolve to the environment's active public key during a coordinated test. Verify a CRM connection and an approved write through to the linked record before treating a hosted environment as ready for beta. [Audit checkpoints](adr/0033-tamper-evident-approvals.md) · [Beta release gates](adr/0047-beta-sync-release-gates.md)

## Rotate keys and retire bindings

**Audit signing key.** In an approved maintenance window, pause write activity and let in-flight work settle. Generate a fresh signer and preserve the old public JWK in `EARSHOT_AUDIT_RETIRED_KEYS` with a `retiredAt` no earlier than the last checkpoint it signed. Replace the active secret once for the environment, then deploy edge and web in that order. Confirm the new active and old retired public keys through `/api/audit/keys` and verify checkpoints signed before and after the rotation before resuming activity. Audit signer rotation does not re-encrypt rows.

**CRM master key.** Reconcile any uncertain delivery and pause sync before disconnecting affected connections. Replace the CRM master key in that environment, deploy both Workers, then reconnect and verify the intended provider identity. Reconnection creates a new connection identity. Use the existing job recovery rules for old deliveries. [CRM connections](adr/0043-crm-connections.md) · [Sync replay](adr/0040-the-sync-outbox.md)

**Retired credentials.** Deploying with a secrets file preserves Worker secrets omitted from that file. When an optional provider is retired, revoke its credential and remove the stale bindings from the affected Workers in an authorized maintenance window. After the device-only capture release, remove any old `EARSHOT_VAULT_MASTER_KEY` from the web Worker's settings and GitHub. The beta deploy workflow does not provision this binding. [Cloudflare Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

## Verify capture and CRM from the product

Use an isolated account, synthetic company and short synthetic debrief. Get the owner's approval for each real provider and any associated spend before starting. Configure the Workers through the protected environment above. For a fresh preview, set `EMAIL_FROM` and `RESEND_API_KEY`, and put the tester's address in that environment's `EARSHOT_INVITED_EMAILS`, so they can sign in. Production also supports the configured GitHub or Google sign-in.

1. In **Settings → Keys**, add a speech key (Deepgram) and one model key (Groq or Anthropic) to this browser. The browser checks each provider directly. If a provider blocks a browser check, record that limitation. Saving an unchecked key gives no evidence that capture will work. Enable the Groq second witness only for an authorized witness check. [AI key handling](adr/0048-device-provider-calls.md)
2. In **Settings → CRM**, confirm a recent sign-in and verify the destination. For Twenty, allow the exact HTTPS workspace origin on both Workers and verify its API key. For HubSpot, start with a scoped workspace Service Key. Attio needs a scoped workspace token. The HubSpot and Attio adapters use fixed vendor origins. Confirm the account name and required permissions. The optional personal HubSpot flow starts from a verified portal and needs a registered user-level app. [Workspace permissions and user grants](adr/0051-provider-connections.md)
3. In **Capture**, record the short debrief, end it, and check the resulting transcript, proposed note and evidenced recap. Verify that provider credentials stay off Earshot requests and session messages using a local inspection that retains no credentials or transcripts. Record the provider, browser, revision and result using synthetic labels.
4. Follow the full HubSpot G1 procedure on the intended company, or the scoped Attio check as applicable. Keep the signed checkpoints and sanitized counts from the separate hosting and CRM acceptance checks. [Sandbox procedures](crm-live.md)

When the preview window ends, set `EARSHOT_DEPLOY_PREVIEWS` to `false`. Closing the preview PR then deletes its resources, and the daily janitor deletes what that missed. Once nothing is left, remove the variable: without it, neither job runs.
