# 0043. Verified CRM connections

## Decision

A workspace owner connects Twenty in Settings by sending its origin and workspace API key to `POST /api/crm/connections`. Both connect and disconnect require the browser’s own origin and a known sign-in method within five minutes. The server checks those before reading a key. The initial provider registry contained Twenty. The adapter verifies the workspace and reads its schema before the transaction opens. The transaction stores its verified identity and version-one default mapping, then appends `crm.connected` and signs a checkpoint. Concurrent connects to the same workspace, provider, origin and account can succeed once.

Set `EARSHOT_TWENTY_ORIGINS` on both Workers to a comma-separated list of exact operator-trusted HTTPS origins whose hostnames and DNS the operator controls or trusts. No wildcard, userinfo, path, query or fragment is accepted. An explicitly listed `http://127.0.0.1:PORT` also works in development. A request can carry a bearer only to its approved origin. Both Workers refuse provider redirects. Limit the list to the Twenty installations this deployment serves.

Configure the same independent, base64-encoded 32-byte `EARSHOT_CRM_MASTER_KEY` on both Workers. Each connection gets a random data key. AES-256-GCM binds the secret and its wrapped data key to a versioned encoding of the workspace ID, connection ID, provider, verified account ID and canonical origin. The vault rotation utility continues to cover legacy rows under its original key. Settings can verify and replace a key for the same account in place. During a planned CRM master-key change, disconnect the affected accounts, install the replacement on both Workers, and reconnect to verify their current identities.

The outbox reads the mapping, schema and verified account from the tenant’s connection row. Each outbound call carries that identity to the Durable Object named by connection ID. The object rechecks its own ID, the requested origin, the operator allowlist and the exact active row under tenant RLS before decrypting. A provider authentication refusal records `needs_reauth`. An operator may withdraw an allowed origin at any time. The listing returns safe account summaries and web-side readiness. Deployment checks must provision the same CRM key and origin policy on the edge Worker before enabling external sync.

Disconnect erases the encrypted key and wrapped data key, clears the cached schema and mapping and tombstones the row in the same transaction as `crm.disconnected` and its signed checkpoint. This retains the mirror’s foreign keys, the historical destination ID and completed job evidence. A reconnect creates a fresh identity and cannot redirect an existing approval. A provider request already released before revocation can finish. Disconnect remains available if the CRM master key is unavailable.

In zero-setup `next dev`, PGlite lives in the web process. The in-process runner uses the same scoped credential lookup and outbound request guard, and keeps a limiter per connection. The approval window, retry steps and signed audit writes follow the existing outbox.

HubSpot Service Keys, Attio workspace tokens, personal delivery, and same-account replacement are specified in [ADR-0051](0051-provider-connections.md).
