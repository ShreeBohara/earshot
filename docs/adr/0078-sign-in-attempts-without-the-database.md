# ADR 0078. A stranger's sign-in attempts don't reach the database

## Status

Accepted (2026-12-23). It amends ADR-0006.

## Context

A hosted copy's database goes to sleep after five quiet minutes, and its plan counts the hours it's awake. Neon's free plan pays for a bit more than half a month. After that, Earshot is down until the next one.

Almost every request to `/api/auth` counted itself in Postgres before anything else happened, even one to an address that doesn't exist. Bots try sign-in addresses on every public site. One attempt every few minutes would have kept the database awake for good.

## Decision

- **Cloudflare counts the attempts.** Its [rate limiter](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) is bound to the web Worker as `SIGN_IN_LIMITER`: 20 requests a minute for each visitor and endpoint. A visitor is an IP address, because nobody has signed in yet. A server without the limiter counts in Postgres, with ADR-0006's limits.
- **Email links keep their limits in Postgres:** 5 in 10 minutes for each IP address and each email address. Cloudflare's limiter can't count for longer than a minute, and a link is stored in the database anyway.
- **The state of a GitHub or Google sign-in is an encrypted cookie,** not a row. So starting one needs no database, and neither does coming back with a made-up code. Earshot looks for an account only after the provider has vouched for the person.
- **Only the 11 endpoints that Earshot's pages call answer.** Better Auth serves 28 more, for passwords, linked accounts and changes of address. They answer 404 now. Two of them looked up any reset token somebody sent, although Earshot has no passwords.
- **A server without email refuses a link first.** It used to store the link, and then find that it couldn't send it.

The counting and the refusals are one small Better Auth plugin, `apps/web/lib/auth/gate.ts`. It runs before each endpoint, and only for requests from outside. Earshot's own server code can still call any endpoint.

## What still reaches the database without an account

- asking to sign in with a passkey, because the question it has to answer is stored;
- asking for an email link or opening one, on a copy that sends them;
- finishing a GitHub or Google sign-in, even for somebody who isn't invited. Earshot looks for their account.

The limits slow these down, but one request every few minutes is under any limit. So a person who wants to keep the database awake still can. A bot that tries every address it knows can't.

## Considered

- **Better Auth's own option for another counter store.** It swaps where the counts are kept, and would still count requests to addresses that don't exist. The other three changes would need a plugin anyway.
- **Counting in a Durable Object.** It's exact. It also adds a trip to one place in the world to every attempt, and it costs money for each. These limits don't need to be exact.
- **A "are you human?" check.** It would stop a person's script too. It loads another company's code into the sign-in page, which the security policy refuses (ADR-0074).

## Consequences

- Cloudflare's limiter is approximate, and each of its locations counts apart. Some attempts over 20 get through. Guessing isn't what the limit has to stop: a link's token is random and works once, and a passkey is a signature.
- People behind one IP address share its 20 a minute for each endpoint. Before, it was 10 or 20, depending on the endpoint.
- Workers that name the same `namespace_id` share counters, so the key starts with the copy's own host.
- If the limiter fails, the request goes ahead and the log says so.
- A new page that calls another Better Auth endpoint gets a 404 until the endpoint is on the list in `gate.ts`.
- Better Auth deleted old counters only when it counted in Postgres itself. Earshot's own counters live in the same table and can hold a user id or an IP address, so `throttle.ts` now deletes the old ones.

## Tests

`apps/web/test/auth-gate.test.ts` acts as the stranger. It sends a request to every endpoint that Better Auth has, as a hosted copy runs it, and lists the ones that queried the database. An endpoint that comes with a Better Auth update is tried too, without a change to the test. Others check that a made-up code or token gets nowhere, that a sign-in started in one browser can't be finished in another, and that spelling an address differently gives nobody more attempts.
