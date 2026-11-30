# Local Twenty release gates

Run `pnpm --filter @earshot/crm test:twenty` with Node 26 and a local Docker daemon. The runner uses the cached images in [compose.yml](compose.yml), waits for the services, and runs the adapter conformance suite, the review-to-write test and the 200-job chaos test sequentially. It creates a fresh fixture on an available `127.0.0.1` port and removes its own Compose project and volumes afterward.

The fixture workspace uses a generated `example.test` address, password, and short-lived API key. The key stays in the bootstrap process and its test child. The runner refuses remote Docker contexts, and the bootstrap and tests require a loopback origin and reject redirects. The fixture raises the provider's rate limit to let the suite run in one batch. The fake conformance suite covers rate limiting, credential redaction, and request goldens.

Run `pnpm --filter @earshot/crm test test/live-twenty-bootstrap.test.ts` to check the bootstrap with synthetic responses without Docker.
