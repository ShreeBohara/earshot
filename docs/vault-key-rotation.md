# Legacy vault maintenance

Phase 6 moved AI calls to the device and retired the web Worker's AI-key vault. Settings → Keys lets the owner inspect legacy entry metadata and remove an entry. The beta deployment configuration omits the old vault master key. [Device AI credentials](adr/0048-device-provider-calls.md) · [Hosting configuration](beta-hosting.md)

The historical offline database tool `db:rotate-vault-key` rewraps legacy AI credential envelopes and unverified legacy CRM rows whose account ID is null. Verified CRM connections use a separate key and bind each envelope to its provider account, connection, workspace and origin. The legacy command excludes those rows. [Rotation implementation](../packages/db/src/vault-rotation.ts) · [Verified CRM credentials](adr/0043-crm-connections.md)

Operators maintaining the earlier release can consult the instructions written for that revision. [Phase 5 vault rotation procedure](https://github.com/ShreeBohara/earshot/blob/b5ada60/docs/vault-key-rotation.md)
