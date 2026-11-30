# ADR 0052. Validate both Workers before a beta deployment

## Decision

Prepare the web and edge configuration together before a production migration or preview provisioning step. Both Workers need the same signing key to create audit checkpoints, the same separate encryption key for CRM credentials, the same allowed Twenty origins, and a consistent HubSpot callback when personal authorization is configured. A partial deployment can otherwise appear healthy while approved changes fail. Local preflight checks the required configuration and prepares private files for the two Workers. A missing or malformed setting fails the job before it changes hosted resources.

Production and preview each have an explicit owner-controlled enable switch and their existing GitHub environment. The presence of an account ID alone used to enable automatic deployment. The preview still uses the pinned Neon branch action. Its generated connection URLs and password go through a private, temporary output file. The job removes those files on completion. Configuration goes to the intended environment only.

## Evidence and remaining work

The scripts tests use generated synthetic secrets, check configuration parity, reject invalid or mixed settings, and verify cleanup and protection of generated files. The hosted smoke checks revision and audit readiness. The operator still has to verify an edge checkpoint, a web checkpoint and a real authorized write in the target environment. Rotation and provider retirement instructions are in the [hosting guide](../beta-hosting.md).
