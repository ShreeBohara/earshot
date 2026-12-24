# ADR 0081. Red means "these words caused this", and nothing else

## Status

Accepted (2026-12-23). It replaces two parts of ADR-0012: the default look (ink on warm paper, three typefaces) and a failure in red. The rest of ADR-0012 stands: shadcn/ui on Base UI, OKLCH tokens in a package of their own, contrast proved by tests, and two themes of equal rank.

## Context

Earshot's one claim is that every change to the CRM comes from words the rep said. The interface said so in small gray print: under each value stood a quote in a typewriter face, and nothing else on the page showed what belongs to what. The look around it, paper with a serif and an ink button, was one that many products share.

The new look draws the claim. A red cord runs from the rep's words to the field they fill. That works only while red says nothing else, and until now red said "failed".

## Decision

**Red is the cord, and the cord means "these words caused this".** Its token is `cord`. It marks the rep's words where they back a value (the `evidence` utility), the bar beside a longer quote, and the plug in Earshot's own mark. No button, error, count or link is red.

**A failure is violet,** and so is an action that can't be undone, like deleting an account. Pink would sit closer to the old habit, but for people who don't see blue well (tritanopia) it turns into the cord's red. Simulated for that, violet stays about twice as far from the cord as pink does, in both themes.

**A proposal has no color, and neither does a rejection.** A proposal waits in quiet ink. A rejection is a gray ×, because the rep decided it and nothing went wrong.

**Color is never the only sign.** Every state keeps its word and its icon. That matters most for amber: to people with red–green color blindness, the amber of "Needs a check" and the cord's red look alike. One is a triangle with words, the other a thick line under a quote.

**The ground is green:** a faceplate, pale by day and deep at night. Red shows on it better than on white, and it leaves amber and violet free for the states.

- A plate (a card, a panel, a field) is lighter than the page in both themes, with a hard lower edge instead of a glow.
- Quiet buttons, chips and wells are darker than both, so a button looks the same on a plate as on the page.
- The page's lightness is the generator's fourth input, after the base, the accent and the contrast.

**One typeface: Instrument Sans,** in one file with a weight and a width axis. Headings are bold and three quarters wide. The device's own typewriter face is left for codes, such as a key or a request ID.

## Consequences

- Text, borders, states and the cord are checked for contrast on all five surfaces of both themes, also with other inputs. A test keeps every state's hue at least 35° away from the cord's, and the cord's ramp out of every other token.
- Somebody who expects an error in red has to read it once. It says what happened, beside an icon.
- An English page loads one font file of 44 KB, where it loaded four of 81 KB together. A page with a name like Łukasz or Zoë loads a second, of 19 or 13 KB.
- Whoever wants a red button, badge or warning later has to replace this decision first.
