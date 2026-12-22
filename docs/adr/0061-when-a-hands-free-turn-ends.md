# ADR 0061. Keep a hands-free turn open while the rep is only pausing

## Status

Accepted (2026-12-21), after the second debrief on real providers. It changes one line of ADR-0022: the provider's endpointing no longer decides hands-free turns by itself.

## Context

In the second real debrief (Deepgram Nova-3, hands-free), one line of the script came out as three turns:

| Turn | Words | From | To |
|---|---|---|---|
| 1 | "Coastal Power Systems in Atlanta, Allen Foster, their COO," | 2.40 s | 8.59 s |
| 2 | "Counter signed the site rollout this morning. So market closed won." | 9.24 s | 15.15 s |
| 3 | "To one." | 16.25 s | 17.61 s |

Each turn is read on its own, so the account, the event and the stage never met. The pauses inside the line were 650 ms and 1,100 ms. The breaks between lines were 7,750, 3,410 and 4,270 ms in that run, and 9,760 ms or more in the first.

The obvious cause, a short endpointing time, isn't it. In our Nova-3 adapter, `endpointing=500` only finishes an utterance. The turn ends on Deepgram's `UtteranceEnd`, set to 1,300 ms, twice the first pause. It ended the turn anyway because the message came late: about 2 s after "COO,", when "Counter signed" was already being said. Deepgram's documentation says as much: `UtteranceEnd` is worked out from gaps between the words of interim results, which come about once a second, and it fires on such a gap even if speech is continuing. So no value of `utterance_end_ms` (1,000 to 5,000) fixes this, and a longer one slows every card.

## Decision

The engine decides, not the provider (`packages/voice/src/engines/debrief/turn-hold.ts`). When the provider ends a hands-free turn, the engine looks at two things: whether the voice detector hears the rep again, and whether the words read as a finished sentence (they end in a period, a question mark or an exclamation mark).

| When the provider ends the turn | The turn stays open until |
|---|---|
| The words read as finished, and the rep is quiet | it ends at once |
| The words end in a comma or in nothing | 2.5 s after the last word |
| The rep is already talking again | 4 s after the last word, if no words come |

If more words come, they join the turn, and it waits for the provider's next end of turn. If that never comes, because the words were taken back, the turn ends 5 s after the last of them.

- **2.5 s** is above the longest pause inside a line (1,100 ms) and below the shortest real break (3,410 ms).
- **4 s** is only a cap. The detector also hears a television, and a turn mustn't wait for that forever.
- **Speech counts as new only 1.2 s after the last word.** The detector keeps reporting speech for that long after the last sound, so before then it says nothing.

The rule is in the engine, so every speech engine follows it: Nova-3 and Flux, whose text is punctuated, and AssemblyAI. Our AssemblyAI adapter asks for unformatted turns, whose text has no punctuation to read, so only the "talking again" part applies there. The adapter says which it is (`SttAdapter.punctuates`).

Push-to-talk doesn't change. A press is a turn.

## What it does to a card's speed

- **A finished sentence: nothing.** In all six turns measured over both runs, the detector had gone quiet before the provider's end of turn arrived, so the turn ends when it did before.
- **An unfinished one: up to about 1.2 s later**, 2.5 s after the last word where Deepgram's own wait is 1.3 s.
- **A finished sentence with the next one right behind it:** its cards come after both.

The measured "1.1 to 1.7 s to a card" counts from the moment the detector reports the end of speech, about 1.2 s after the last word. From the last word itself it is about 2.3 to 2.9 s, before and after this change.

## Why not

- **Raise `endpointing` or `utterance_end_ms`.** The first doesn't end turns. The second delays every card and still fires in mid-speech.
- **Switch to Flux, whose model judges the end of a turn.** It may well be better at this. It is another provider choice, and needs its own comparison on real speech.
- **Join turns afterwards, when cards are made.** The first turn has been read and shown by then, and a card that changes under the rep's eyes is worse than one that comes a second later.

## Consequences

- A turn can hold several utterances in hands-free, as it always could in push-to-talk. Everything downstream already reads a turn's utterances together.
- A rep who pauses for less than about two seconds between sentences gets one longer turn rather than several.
- The fake speech engine can pause in the middle of a sentence (`FakeSttTurn.pauses`), and `packages/voice/test/debrief-engine.test.ts` replays the second run's timing with it. The detector in that replay follows the words with the real one's 1.2 s tail. In the real run it seemed to go quiet a little sooner before "To one.", so there those two words might still have been a turn of their own.
- After a dropped connection the engine sends the audio it kept, faster than real time. The last word then looks older than it is, so a pause at exactly that moment can still split a sentence.
