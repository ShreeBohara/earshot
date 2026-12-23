# ADR 0072. On a hosted Earshot, only invited people can create an account

## Status

Accepted (2026-12-23). It amends ADR-0006.

## Context

The beta is invite-only, but nothing enforced it. Any magic link, GitHub or Google sign-in created an account, so a stranger who found the address of a hosted copy could use the owner's database, email allowance and Workers budget.

## Decision

- **The list is a secret.** `EARSHOT_INVITED_EMAILS` on the web Worker holds the invited addresses, separated by commas, semicolons, spaces or new lines. Capital letters don't matter. Nothing else is rewritten, so `ana+crm@acme.example` and `ana@acme.example` are two people. Addresses are personal data: they stay out of the repo, and the logger redacts them.
- **No list means nobody new, unless the server is on your own machine.**

| Server | With a list | With no list | With `*` |
|---|---|---|---|
| `next dev`, or a built bundle on localhost | the people on it | anyone | anyone |
| Any built bundle on a public address, or a labelled deploy (`production`, `pr-12`) | the people on it | nobody new | anyone |

- **The public address counts, not only the label.** The template's `DEPLOY_ENV` says `development` whoever deploys it, so the label alone would leave a by-hand deploy open to everyone.
- **One check sits below every sign-in method.** Better Auth creates every user through its `user.create.before` hook, and the check is there. A method added later is covered without a change.
- **Only an address the provider has verified counts.** Anyone can type an invited address into a GitHub profile. A magic link proves its own address. An unverified address gets the answer Better Auth gives when one matches an existing account, so it can't show whether the address has an account or an invitation.
- **Signing in never needs an invitation.** Someone who already has an account isn't looked up on the list. Taking an address off it stops a new account, not an existing one.
- **Asking for a magic link reveals nothing.** The list isn't read until the link is opened, so everyone gets the same answer, after the same work. Whoever opens the link controls the mailbox, and only they learn that they aren't invited.
- **A refused person gets a page, not an error code:** they aren't on the list, no account was created, and here is the demo.
- **The deploy preflight is stricter than the Worker.** Production needs at least one way to sign in and a list with no entry it can't read, and `*` is refused. A preview may leave the list out. The Worker itself skips an entry it can't read and logs how many, so a typo can't take sign-in down.

## Considered

- **Invitations in the database, with a page to manage them.** It needs an admin role and its screens. A setting is enough for a small beta. This is the next step once someone other than the operator sends invitations.
- **Refusing at the magic-link request.** Either the answer shows who is invited, or a refusal has to look like success, which also hides an email that failed to send. GitHub and Google would need a second check.
- **Putting Cloudflare Access in front.** It would also close the landing page and the demo.

## Consequences

- Someone who runs their own copy on a public address has one more setting: their team's addresses, or `*`. The template with no list lets nobody in, and the log says why.
- Strangers can still make a hosted Earshot send them sign-in emails, within the existing limits (5 per address and 5 per IP address in 10 minutes). That can use up an email plan's allowance, though it can't create an account.
- Changing the list means deploying again, or setting the secret directly. [Hosting guide](../beta-hosting.md#invite-people)
- Cloudflare allows 5 KB per setting, which is about 150 addresses.

## Tests

`apps/web/test/invites.test.ts` runs Better Auth's real handler as a hosted build does, on PGlite with GitHub and Google stubbed. A stranger gets no account by magic link, GitHub, Google or a Google ID token, with the list set or missing. An invited person does, and someone with an account still signs in, by passkey too. `scripts/deploy-config.test.ts` covers the preflight, and the browser test checks the page in light and dark. After a deploy, the smoke test checks that the sign-in page says it's invite-only.
