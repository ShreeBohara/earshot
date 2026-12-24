# ADR 0062. Ask "All done?" in hands-free, and stop listening after a quiet spell

## Status

Accepted (2026-12-21), after the second debrief on real providers. It adds to ADR-0022 (hands-free) and ADR-0024 (an idle session), and overrides neither. Amended by ADR-0076 (2026-12-23): "That's all from" a company the session holds brings up the question too, without the shorter pause, and the phrases now live in `@earshot/understanding/closing`.

## Context

In that debrief the rep said "That's everything", and hands-free went on listening. Remarks made to someone else in the room were sent to the speech provider and the model as turns of the debrief. The only way to finish was a small End debrief button among the controls, which nothing pointed at.

The engine already closes the speech socket after 20 s of silence, but the microphone stays on, and any speech opens the socket again.

## Decision

**The screen asks, and only the rep ends.** In hands-free, a prompt right under the controls asks "All done?", with End debrief as its main button. It comes:

- **at once, when the rep says so.** The last clause of a finished turn must be one of a short list of phrases ("that's everything", "that's it", "I'm done"), give or take an "okay" or a "thanks". The check is code on the device (`@earshot/understanding/closing`), so it costs no model call. A question, or a longer sentence that starts the same way, doesn't count.
- **after 30 s with no words.** The longest break between lines in the two real debriefs was 23.6 s.

**Then listening pauses:** 10 s after the rep said the debrief was done, or after 60 s with no words. Being done with one customer ("That's all from Blue Harbor") asks at once too, but keeps the 60 s (ADR-0076). This is the pause a hidden iPhone page already uses. The microphone is released, the session stays open, and what was said is kept. Nothing after that ends the debrief but the rep, or the 30-minute limit on an idle session that was there before.

**One click or one key goes on:** the prompt's other button, the round microphone button, or Space, which has no other job in hands-free. The session and its audio clock carry on. Talking also answers the question while Earshot still listens: the prompt goes away with the first word.

Details that matter:

- Quiet counts from the last word, not from the last sound, because the voice detector also hears a television. If it hears speech at the moment of the pause, the pause waits up to 5 s for words.
- Time while the speech provider is unreachable doesn't count. The rep can't be heard then, so quiet says nothing.
- If nothing was ever said, there is no "All done?". Listening pauses after 60 s, and the main button is Keep listening.
- The prompt never takes the focus. A status region that is on the page from the start announces it, and the pause. If the prompt goes away with the focus inside it, the focus moves to the microphone button.
- The docked bar on other pages says "All done?" and makes End its main button.

Push-to-talk never asks and never pauses. It only listens while the button is held.

## Why not

- **End the debrief automatically.** "That's it" can be about anything, and a debrief that ends itself in the middle of a thought can't be reopened.
- **Pause as soon as the rep says they're done.** People add one more thing. Ten seconds costs little and catches it.
- **Keep the microphone on and drop what it hears.** The browser would still show a live microphone, and the promise that nothing is sent would rest on our code alone.
- **Ask the model whether the rep is done.** It costs a call per turn on the user's key, and answers later than a list of phrases.

## Consequences

- Remarks made within the first 10 s after "That's everything" are still heard as part of the debrief.
- Going on after a pause starts the microphone again, which takes a moment, and some browsers ask for permission again.
- Phrases outside the list, and other languages, wait for the 30 s of quiet.
- Fake mode (`?voice=fake`) now says its lines by itself in hands-free, so the whole path runs in a browser test at $0 (`apps/web/e2e/capture/hands-free-done.spec.ts`).
