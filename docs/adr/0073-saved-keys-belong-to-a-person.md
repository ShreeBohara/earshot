# ADR 0073. Saved AI keys belong to the person who saved them

## Status

Accepted (2026-12-23). It amends ADR-0021.

## Context

AI keys were saved per browser, not per person. Signing out left them there, so the next person to sign in on that browser saw them listed and could run debriefs on them, on the first person's bill. Deleting an account left them too, although the dialog promised that stored keys would go: only the old server vault's rows did.

## Decision

- **Every key has an owner.** The store opens for one person, by user id, and never lists, opens or removes anybody else's key. The owner is part of the record's id and of the data its encryption authenticates, so a record moved to another person doesn't open.
- **Signing out keeps your keys for you.** They're there when you sign in again, and closed to everybody else. When this browser holds any, the account menu also offers **Sign out and remove my keys**, for a computer other people use. If they can't be removed, you stay signed in and are told.
- **Deleting your account removes your keys from the browser you do it in.** If that fails, the next page says so and how to remove them by hand. Another browser keeps its own, so the dialog says to remove those first.
- **An open page asks every time.** A tab can stay open after a sign-out in another one. The browser records whose keys are open (`earshot.keys.open-for` in localStorage, a user id, never a name or an email). A page records its person once, checks before every use, and closes its keys when another tab signs out or somebody else signs in. Where the browser blocks that record, the keys stay closed.
- **Keys saved before this go to one person.** That's whoever is signed in when the app first opens after the upgrade, on any page. The browser remembers who, so nobody else ever gets one, even if a tab from before the upgrade saves another later. Each key is encrypted again for its owner and replaces the old record in one transaction, so an upgrade cut short carries on next time and loses nothing.

## Considered

- **Removing the keys at every sign-out.** It's the simplest thing to promise. But providers show a key once, so people would have to make a new one each time or keep a copy somewhere less safe. It stays as a choice at sign-out.
- **Encrypting each person's keys under a secret the server hands out at sign-in.** Then a signed-out browser couldn't open them at all, whoever sits at it. It also means the server holds half of what opens a key, and losing that half loses the keys. This is the next step if people start sharing computers.

## Consequences

- This keeps people apart inside Earshot. It isn't a lock against somebody who controls the browser: with developer tools on the same computer account, they can use the same wrapping key on any record. [What it doesn't protect](../threat-model.md#known-gaps)
- Two people who shared a browser before this lose track of whose keys were whose. The first one to open Earshot gets them all.
- The encryption key in the browser is shared by everybody's records, so removing one person's keys no longer deletes it.
- Going back to an older version can't open the new records, and it would list everybody's labels and last four characters.
- In local development, deleting `apps/web/.data/` makes everybody a new person, so keys have to be added again.

## Tests

`packages/keys/test/device-store.test.ts` upgrades keys written by a word-for-word copy of the old store, also when the upgrade is cut short, when two tabs run it at once, and when an old tab saves one later. `apps/web/test/saved-keys.test.ts` runs several open pages on one browser. The browser tests (`apps/web/e2e/keys.spec.ts`) go through the real screens with a made-up key: two people on one browser with an old tab left open, both ways to sign out, deleting the account, and the upgrade.
