# ADR 0050. Deliver local captures to PGlite and verify Twenty from Chromium

## Decision

Under `pnpm dev`, the web process owns PGlite and the edge Worker owns each session’s SQLite log. The Worker queue uses the same sequence checks, overlap comparison, gap repair and acknowledgement as the hosted Postgres path. In development it sends signed store operations to the loopback web origin. The receiver runs the shared transactional writer that appends events, rebuilds projections, creates seal jobs and signs review checkpoints. It starts pending jobs through the normal development dispatcher. A missing store causes the queue to retry.

The local edge launcher creates a random 256-bit HMAC capability under `apps/web/.data/dev-flush.env`. It creates the file atomically with owner-only permissions, reuses it across local restarts and passes it to Wrangler as an environment file. Git ignores the data directory. The web app loads the key within its development-only handler. Neither provider keys nor hosted service credentials participate. The endpoint is unavailable in production builds and when the web Worker uses a database URL.

Each request binds the method, fixed route, exact body and timestamp. Each receipt binds the requesting signature, response status and exact response body under a separate signing domain. Local HTTP origins are restricted to literal loopback addresses and `localhost`. The sender handles redirects manually and the receiver rejects browser-originated calls. A valid operation must name a session the web app already created for the supplied user and workspace, under tenant RLS. Appends are contiguous, carry at most 64 events and stay within 512 KiB. Overlap queries return at most 5,000 event IDs. A replayed append detects the original sequence and IDs. A replayed start can select only that session’s pending work.

## Browser gate

The CRM CI job starts a disposable, digest-pinned Twenty stack and launches the capture gate in Chromium. It creates an isolated synthetic company in Twenty, connects via Settings and verifies that a normal session sees the mirrored company. Chromium uses its fake microphone with deterministic provider responses on browser-intercepted AI origins. The app’s session creation, device provider adapters, socket, queue, inbox and approval route all run normally. The test turns off Playwright traces and screenshots to keep the disposable credential out of artifacts.

A loopback proxy records the method, path and body of every authorized CRM mutation before forwarding it. A repeated request still counts if Twenty rejects it. Its only upstream is the fixture. The gate compares the complete note and association mutation bodies against the displayed draft preview, checks the persisted Twenty note and company link independently through the raw API, and repeats the approval followed by inbox reload. The recording and provider queries must still show one note create and one association create. The Twenty adapter renders the deterministic client-assigned record ID wherever a later request refers to an earlier create.

Run `pnpm --filter @earshot/crm test:twenty` for the complete fixture. Pass `--browser-only` to its runner to isolate this gate. The CRM runner tears down its Compose project and volumes after either outcome.
