# CRM dry gate and owner sandbox kit

Run the offline gate from the repository root with Node 26 and the repository's pnpm version.

```sh
pnpm --filter @earshot/crm crm:gate --dry
```

The command exercises the Twenty, HubSpot and Attio adapters through their in-memory HTTP fakes. It plans the same edited-and-approved synthetic note against a company, compares the credential-masked preview with each outgoing mutation, checks the write outcomes, and reads back exactly one matching note with the approved body and exactly one association to the fixture. A second scenario loses the response after a commit and recovers the note without sending another create. For HubSpot and Attio it also requires an empty reconciliation result while the fake hides the association, then proves that the original note is found when visibility returns. Twenty finds its committed note by its deterministic ID and writes the separate association.

The offline command uses zero provider calls and no provider configuration or credentials from the environment. Exit zero requires both scenarios for all three adapters. Its one bounded JSON line contains check outcomes and counts. Each provider's broader conformance suite remains evidence for G3. The real Twenty review-to-write and chaos suites run with the disposable Docker stack described in [ADR-0042](adr/0042-twenty-adapter.md).

## Owner sandbox smoke check

Only the repository owner should run this check. Prepare one provider at a time. Use an isolated sandbox with synthetic data and without workflows, outbound integrations or real contacts.

- **HubSpot**. Use a dedicated developer test account or an isolated sandbox containing only synthetic data. The command verifies that the credential's portal ID equals the expected portal and that the account reports `DEVELOPER_TEST` or `SANDBOX`. Use a test-account credential that can read account details, read the specific company and note, retrieve note/company association metadata and links, and create a note.
- **Attio**. Use a separate disposable workspace named exactly `Earshot WP10 disposable workspace`. Attio's identity response supplies an active token and workspace identity. The owner establishes isolation by creating a workspace exclusively for synthetic tests, and the command checks its configured ID and name. Use a disposable workspace token permitted to read the company object definition and company record and to read and write notes.
- **Both providers**. In the provider UI, create a new company named exactly `Earshot WP10 disposable company` with no other data or notes attached. Capture only its ID and the workspace or portal ID for the command. Use a new fixture for each check and avoid concurrent runs for the same fixture.

The HubSpot account-details endpoint lists the OAuth scope. Verify that the specific sandbox credential can read it. Attio must return both the workspace ID and its name from its identity endpoint. The gate stops during its identity check when either provider withholds the necessary information. [HubSpot account details](https://developers.hubspot.com/docs/api-reference/latest/account/account-information/get-account-details) · [HubSpot associations](https://developers.hubspot.com/docs/api-reference/latest/crm/associations/associate-records/guide) · [Attio object metadata](https://docs.attio.com/rest-api/endpoint-reference/objects/get-an-object) · [Attio note readback](https://docs.attio.com/rest-api/endpoint-reference/notes/list-notes)

### Local run

Use an owner-controlled checkout of the intended revision. Export `EARSHOT_CRM_LIVE_TOKEN`, `EARSHOT_CRM_LIVE_ACCOUNT_ID` and `EARSHOT_CRM_LIVE_COMPANY_ID` from your secret store. Keep their values out of commands, shell history, files and logs. Opt in for one run.

```sh
EARSHOT_CRM_LIVE=disposable-sandbox-only pnpm --filter @earshot/crm crm:gate --live hubspot
# Or choose attio with only that sandbox's settings exported.
```

### GitHub Actions run

Create protected environments `crm-live-hubspot` and `crm-live-attio`. Restrict each environment to the default branch and the owner's approval. Configure the environment secrets `CRM_LIVE_TOKEN`, `CRM_LIVE_ACCOUNT_ID` and `CRM_LIVE_COMPANY_ID` with the matching sandbox settings. Enable the repository variable `CRM_LIVE_ENABLED=true` only when ready to run. On the default branch, dispatch the **crm-live** workflow as the repository owner, choose the provider and tick the confirmation. GitHub re-runs are disabled for the live job. Disable the repository variable and remove the temporary credentials after use.

### Evidence and cleanup

The live command permits up to 20 scoped requests to the fixed provider origin, rejects redirects and allows at most one matching note mutation. It checks the sandbox identity, company name, absence of existing notes and note-to-company metadata before sending. A passing report verifies a new note, its approved text and its association by a separate read. The report contains counts and fixed status labels without identifiers, credentials, payloads or provider error text. Retain the sanitized report with the source revision and the UTC run time.

The `inspect_sandbox` result means a write attempt may have reached the provider without verified readback. Stop and inspect the fixture in the provider UI. Visibility can lag, so an empty view immediately after a failure does not settle delivery. After a pass or a failure, remove only the synthetic note whose first line starts `Earshot WP10 synthetic verification.` and ends with the Earshot reference line, if present on that fixture. Then remove the empty synthetic company you created for the run. If you cannot establish delivery or identify the note safely, retain the fixture for investigation. Revoke the temporary token when you're done. The command performs no cleanup mutations.

### Full HubSpot product G1

**Observed result.** HubSpot G1 passed on November 30, 2026 at 15:45 UTC on `0ce9706a1f8a`. A local Earshot stack used a fake microphone and scripted speech and model responses for one turn. Earshot’s mirror contained the intended company from a real Free developer test account. The sealed inbox showed one pending note. The preview showed the expected HubSpot account, company and note content in one POST. One approval produced one outbox job, and **Reviewed** showed **Synced**. Reloading HubSpot’s Notes view independently confirmed one native note with the approved text and marker. Its association picker showed only the intended company. The company started with zero activity. Hosted Earshot and real AI provider verification remain pending.

**Observed setup.** **Settings → CRM** verified the workspace Service Key by reading account identity and schema. The selected scopes were `crm.objects.companies.read`, `crm.objects.contacts.read`, `crm.objects.contacts.write`, `crm.objects.deals.read`, `crm.objects.owners.read`, `crm.schemas.companies.read`, `crm.schemas.contacts.read`, `crm.schemas.deals.read` and `oauth`. This records the successful configuration. Minimum scopes are unestablished.

Run this separately from the adapter CLI when the HubSpot connection and an owner-approved capture setup are available.

1. In **Settings → CRM**, select **HubSpot** and use **Verify and connect** with the approved disposable sandbox credential. Confirm the verified connection is the intended sandbox account and its new synthetic company has synced into Earshot.
2. In **Capture**, choose **Start debrief** and name the synthetic company in a short debrief that requests one note. Use only synthetic facts. Choose **End debrief**.
3. Open **Inbox** and wait for the debrief to finish sealing. Open the note card and confirm its linked company and proposed text.
4. Choose **Preview the write** on the linked note. Wait for the requests and “Review these requests, then confirm the same decision to approve.” Verify the HubSpot destination, intended company and note text. Select **Accept** once on that note to approve the reviewed requests. If the preview first asks for a record or edit, finish that choice and inspect the resulting requests before confirming.
5. In **Reviewed**, wait for **Synced**. Independently reload the company in HubSpot and confirm it has exactly one new note with the approved text. Open the note to check that it is associated with that company.

Record the exact revision, destination match, note and association counts, and observed sync status without IDs or CRM data.

The **owner's Attio check** requires the dedicated real workspace and its intended beta configuration. Record the supported note and association outcome and any plan or permission limits you observe. A live kit pass covers only the note path on that exact credential and workspace. See the [beta release gates](adr/0047-beta-sync-release-gates.md) for the full acceptance criteria.
