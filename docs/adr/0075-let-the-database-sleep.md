# ADR 0075. Let the database sleep while nobody uses Earshot

## Status

Accepted (2026-12-23). It amends ADR-0040 and ADR-0045.

## Context

Every minute the edge Worker looked for sync jobs whose start was lost, and read changes from the connected CRMs. Each look opened the database, whether or not anybody was using Earshot.

Neon's database goes to sleep after five minutes without a connection, and costs nothing while it sleeps. Ours would never have slept: about 182 unit-hours a month at the smallest size, where the free plan has 100. So a hosted Earshot that nobody used would have stopped in the middle of each month, or cost about $19 more.

But that look is also what makes an approved card arrive when something goes wrong on the way, so it can't just go.

## Decision

- **Nothing looks while nobody is there.** One small Durable Object, `WatchDO`, remembers when each workspace was last in use. It has an alarm only while there may be something to find. Without one there's no connection to the database and no running object.
- **Being there is a signed-in request.** The web app tells the edge Worker, at most every 30 seconds for each workspace, and no request waits for that. It counts for a minute. The Queue consumer says the same when a seal made jobs, because the rep may have closed the tab by then.
- **One check does three things.** It runs ADR-0040's sweep over every workspace. It reads the CRMs of the workspaces in use, a page each in turns, for up to 45 seconds. Then it asks which of those workspaces have nothing left: no job waiting or being written, and no CRM records still to read.
- **Every minute while somebody is there. After they've gone, only while something is still open**, each wait half as long as they've been gone, for about an hour. When nothing is open, the last check comes within two minutes of the last request, so the database is asleep about seven minutes after somebody leaves.
- **The next check is booked before one starts.** A check that fails, or a Worker that dies in the middle of it, is never the last.
- **A sweep still runs every hour, from the cron.** It doesn't go through the object, so it also holds when the object fails. It reads no CRM.

What this means for an approved card:

| What goes wrong | What happens |
|---|---|
| Its first start is lost | The watch starts it within about four minutes of the approval. |
| The edge Worker can't be reached at all, so the watch isn't told either | The open page asks for news every few seconds until the card has arrived, and the first request that gets through wakes the watch. If the page was closed, the hourly sweep starts it. |
| The Worker dies half way | Workflows carries on from the last finished step. If the job's instance is gone for good, the watch fails the job within minutes and the card offers Retry. |
| The CRM is down | Five retries over about five minutes. After that the card says it failed and offers Retry, as before (ADR-0040). |
| There's no usable signing key | Nothing starts, as before. The job is followed for an hour, then every hour. |

A CRM's changes now arrive within a minute or so of somebody coming back, however long they were away: they're due at once, and a check reads on until it has them all or its time is up. Before, a connection got one page a minute, and only five connections got one.

## Considered

- **Keeping the minute cron, and having it ask an object first.** It lets the database sleep too. It also runs 43,200 times a month to find out, almost always, that there's nothing to do.
- **Only a rarer cron.** The simplest change. A lost start or a dead job would wait up to an hour with the rep looking at the card, and CRM changes would be an hour old.
- **Doing the work on the web app's own requests, without an object.** A lost start is only visible two and a half minutes after the approval. By then the rep may have gone, and nothing would look again before the next cron. A Worker's work after its response also ends after 30 seconds, which is too short for an import.
- **One object for each workspace, or an alarm on `SessionDO` or `ConnectionDO`.** The sweep covers every workspace at once, so several objects would each repeat it. Cloudflare advises against one object for a whole app because of the traffic. This one gets a tiny call or two a minute for each workspace in use, and Cloudflare's guide is about 1,000 a second.
- **A delayed Queue message for each job.** It would follow jobs well, but not CRM changes, and it adds a second way for a job to be lost.
- **Keeping the activity in Postgres.** Reading it would wake the database.
- **Finding the CRMs to read with `crm_mirror_due`.** It answers the most overdue connections of all workspaces, 20 at most. Now those would always be the workspaces nobody uses, and they'd crowd out the ones in use. The check asks each workspace in use instead, under its own row-level security. Zero-setup development still uses the function.
- **A sweep every three hours instead of every hour.** The hourly one is about 15 of the free 100 unit-hours in a quiet month, and this would save 10 of them. It's one line in `wrangler.jsonc` if they're ever needed. It has to stay well under a day, because an approval without a job is only looked for in its first day.

## Consequences

- With nobody there, the database wakes once an hour, for about five minutes.
- Every other way to open the database has the same power over the bill, such as an attempt to sign in, or `GET /api/health?db=1`.
- A tab somebody leaves open doesn't keep the database awake. A page asks for news every few seconds only while it's visible and a card or a debrief is on its way.
- The CRMs of workspaces nobody uses aren't read, so their local copy gets old. A write is safe all the same: it's checked against the CRM just before.
- The first debrief after a long break can start with an old list of records. `POST /api/sessions` takes it from the local copy as it is at that moment, and catching up only starts with the first request. Before, the copy was at most about five minutes old. So a deal made in the CRM that afternoon can be missing, and its card offers a new record. The inbox names the right one once it has arrived, but the capture screen doesn't. It's left for the next work on the CRMs.
- An import can now read as fast as the CRM's own limit allows. It takes turns with everything else at the connection's limiter, one call at a time.
- Cloudflare can't roll a Worker back past the deploy that adds a Durable Object class. Nothing is deployed yet, so nothing is lost now.
- A new kind of background work has to say when it's finished (`settledWorkspaces`), or it's only looked at while somebody is there.

## Tests

- `packages/crm/test/watch.test.ts`: when it looks, when it stops, a check that fails, and somebody coming in while it looks.
- `packages/crm/test/outbox.test.ts`, "the watch": a lost start, a start and a watch that both missed, a Worker that dies half way, an instance gone for good, and a CRM down for five minutes and for an hour. Each card arrives once, or offers a Retry that delivers it once, and then the watch sleeps.
- `packages/db/test/sync-chaos.test.ts`: about 3,100 jobs with crashes, lost starts and CRM errors, followed by the watch and the hourly sweep instead of a sweep every minute.
- `packages/db/test/watch.test.ts`: whose CRM is read, a day's changes in one go, taking turns, and the same rule for "due" as `crm_mirror_due`.
- `apps/edge/test/sync/watch.test.ts` and `apps/edge/test/node/check.test.ts`: the object in workerd, and one whole check on Postgres.
- `apps/web/test/watch.test.ts`: every signed-in request tells the edge, without waiting for it.

Both Workers were also run locally as they're built for production, on a throwaway Postgres (2026-12-23). With every first start lost and the browser closed, a card arrived three minutes after its approval. The last connection to the database came 4.5 minutes after the last request, and the hourly sweep opens one.

## What only a deploy can show

- That Cloudflare wakes a job whose Worker died half way. The local engine has no alarm, so there it was woken by hand. It then finished on its first attempt, with one record in the CRM.
- That Neon's database falls asleep five minutes after the last connection, and what a month of it costs.
