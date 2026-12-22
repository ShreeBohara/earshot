# ADR 0065. Start a debrief the way the rep last talked, and say when Earshot listens

## Status

Accepted (2026-12-22), after the third debrief on real providers. It adds to ADR-0022 (hands-free) and ADR 0062 ("All done?").

## Context

Every debrief started in push-to-talk, and the rep switched to hands-free by hand in each real one. After a debrief ended, the words under the microphone button still said "Hands-free: listening", beside "Microphone off".

Looking at the other states found the same claim in more places: with the microphone blocked, while listening was paused in push-to-talk ("Hold to talk", which did nothing), in the moment `H` takes to replace the engine, and while a clip plays. In one of them the engine was wrong, not only the words: once the speech provider had given up, a hands-free rep who spoke saw "Listening", and "Try again" said the same, but nothing reconnected until 20 s of silence had passed.

## Decision

**The last way used on this device is the way the next debrief starts.** `H`, the Hands-free button and the choice on the start screen all save it, in this browser's localStorage beside the second witness's answer (`apps/web/lib/capture/talk-mode.ts`). A first visit starts in push-to-talk, as before. Where storage is blocked, the choice holds until the page is closed, and nothing is said about it.

**The start screen says it first.** Hands-free listens with no press, so "How do you want to talk?" sits right above Start debrief, with one line on when Earshot listens. The rep can change it there.

**One rule decides what the microphone's words say** (`listeningOf`). The caption, the button and its description for a screen reader all follow it, on the capture screen and in the docked bar:

| What is happening | Hands-free says | Push-to-talk says |
|---|---|---|
| Earshot hears the rep, or a press will work | Hands-free: listening | Hold to talk |
| The speech connection dropped, and the words are being kept | Hands-free: still listening | Hold to talk |
| The speech provider gave up | Hands-free: can't hear you | Hold to talk (the press tries again) |
| A clip is playing | Not listening while a clip plays | Hold to talk (the press stops the clip) |
| The microphone is starting, or `H` is switching | Not listening yet | Not listening yet |
| Paused, blocked, ending or ended | Not listening | Not listening |

**After the provider gives up, hands-free tries again** when the rep talks, or at once on "Try again". It sends what it kept since the last finished words.

## Why not

- **Keep the choice on the account.** The right way to talk depends on the device: a laptop in a quiet room, or a phone in a car park.
- **Make hands-free the default.** Listening without a press should be something the rep has chosen.
- **A setting in Settings → Capture.** The start screen already has the choice, at the moment it matters. A second place could only disagree with it.

## Consequences

- Someone else on the same browser starts the way the last person talked, and sees so before Start.
- Where storage is blocked, the start screen works, but a started debrief still fails: the proposal tray uses the inbox's shortcuts setting, which reads localStorage directly (`apps/web/components/inbox/use-shortcuts-setting.ts`).
- With a key the provider rejects, each new sentence in hands-free tries once more and shows the problem again.
