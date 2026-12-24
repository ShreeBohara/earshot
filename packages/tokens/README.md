# @earshot/tokens

Earshot's design tokens. A generator turns four inputs into a light and a dark theme that pass WCAG contrast checks, writes them as [DTCG 2025.10](https://www.designtokens.org/) token files, and a build turns those into `tokens.css` and `tokens.json`.

The default theme is a green faceplate, pale by day and deep at night, with green-black ink on it. Buttons are ink, so color is left for meaning. Red is the cord: it means "these words caused this" and nothing else. Of the states, amber is a conflict, green is synced, violet is failed, and a proposal has no color. The reasons are in [ADR-0081](../../docs/adr/0081-red-means-these-words-caused-this.md).

## The four inputs

| Input | Meaning | Default |
|---|---|---|
| `base` | Hue and peak chroma of the neutral colors | `164,0.062`: green |
| `accent` | The brand color, as OKLCH lightness, chroma, and hue | `0.258,0.042,166`: green-black ink |
| `contrast` | 0–100: how far text and borders sit from their backgrounds | `50` |
| `page` | How light the page is, in the light and in the dark theme | `0.89,0.28` |

`contrast` moves border steps 6–8 by up to ±0.04 and text steps 11–12 by up to ±0.06 in lightness, away from the background (above 50) or toward it (below 50). `page` moves all five surfaces together. It stays between 0.86 and 0.92 in light and between 0.22 and 0.31 in dark, so there is room for a plate above it and a well below it.

The cord and the hues of the states aren't inputs: what they mean must not change with a theme.

## Regenerating a theme

```sh
pnpm --filter @earshot/tokens theme --base 164,0.062 --accent 0.258,0.042,166 --contrast 50 --page 0.89,0.28
pnpm --filter @earshot/tokens generate
```

`theme` rewrites `tokens/*.tokens.json` and prints the key colors and the lowest contrast ratio per group. It exits with an error if any pair misses its minimum. Any flag you leave out takes its default. Commit the token files: they're the source the build reads, and a test fails if they no longer match a fresh run of the generator with the inputs they record.

`theme` also runs `generate`, which writes `generated/tokens.css` and `generated/tokens.json`. Both are committed, so consumers need no build step, and a test fails if they no longer match the token files. The package exports:

- `@earshot/tokens/tokens.css`: the custom properties below.
- `@earshot/tokens/tokens.json`: one DTCG document with `light` and `dark` groups plus the shared tokens, with references intact.
- `@earshot/tokens`: the TypeScript API (`generateTheme`, `tokenFiles`, `buildCss`, `checkContrast`, the typed hand-written tokens). It has no Node imports, so it runs in the browser, for example in a live theme playground.

## How a theme is built

Every ramp has 12 steps, each with a fixed job:

| Steps | Job |
|---|---|
| 1–5 | Surfaces, with the page on step 3 |
| 6–8 | Borders: subtle, default, strong |
| 9–10 | Solid fills |
| 11–12 | Text: muted, default |

A curve runs toward the text. So the plate, which is lighter than the page in both themes, is step 1 in light and step 4 in dark.

There are six ramps: `neutral`, `accent`, `cord`, and one for each state that has a color (`conflict` at hue 72, `synced` at 154, `failed` at 306).

1. **Lightness.** All ramps in a mode share one curve, tuned until the contrast tests pass. The values are in `src/generate.ts`:
   - light: 0.963 0.927 0.89 0.85 0.834 0.775 0.66 0.535 0.51 0.47 0.42 0.258
   - dark: 0.235 0.248 0.28 0.373 0.405 0.46 0.56 0.69 0.72 0.76 0.825 0.955
2. **Chroma.** Neutrals scale `base` chroma by a curve that follows the lightness, so every surface looks equally green. The accent, the cord, and the states use their own chroma (0.16 for states), full on the solids and tapered at both ends.
3. **Accent solids.** Steps 9–10 of the accent ramp are pinned to the accent's own lightness, then nudged just far enough for `on-accent` to reach 4.5:1. In the dark theme, the lightness becomes max(L, 1.213 − L), so ink at 0.258 becomes the dark theme's text color at 0.955.
4. **A guard.** Strong borders, solid fills, and text must reach their contrast on every surface. The curves get there for the default inputs. For others, a step that falls short moves further from the surfaces until it passes.
5. **Gamut.** Every color is gamut-mapped with the CSS Color 4 algorithm (colorjs.io): into Display P3 for the DTCG `components`, and into sRGB for the `hex` fallback. Colors outside sRGB get `color(display-p3 …)` overrides under `@media (color-gamut: p3)`.

## Semantic tokens

Components use these, never the ramp steps directly. Each is a CSS variable (`--es-bg`) and a DTCG alias (`{semantic.bg}`).

| Token | Light | Dark | Use |
|---|---|---|---|
| `bg` | neutral 3 | neutral 3 | The page |
| `surface` | neutral 1 | neutral 4 | Plates: cards, panels |
| `surface-raised` | neutral 1 | neutral 5 | Popovers, menus, dialogs |
| `quiet` | neutral 4 | neutral 2 | Quiet buttons, chips, hovered rows |
| `well` | neutral 5 | neutral 1 | Sunk into a plate or the page: sockets, tracks |
| `border` | neutral 6 | neutral 6 | Hairlines and dividers |
| `border-strong` | neutral 8 | neutral 8 | Input borders, component edges (3:1) |
| `text` | neutral 12 | neutral 12 | Body text (4.5:1) |
| `text-muted` | neutral 11 | neutral 11 | Secondary text (4.5:1) |
| `accent` | accent 9 | accent 9 | Primary actions |
| `accent-hover` | accent 10 | accent 10 | Hover on primary actions |
| `on-accent` | neutral 3 or 12 | neutral 3 or 12 | Text on `accent` (4.5:1) |
| `focus-ring` | neutral 12 | neutral 12 | Focus rings (3:1) |
| `cord` | cord 9 | cord 9 | The rep's words, and the change they caused (3:1) |
| `state-{proposed,conflict,synced,failed}-bg` | state 2 | state 2 | Soft state background |
| `state-…-border` | state 7 | state 7 | State border |
| `state-…-text` | state 11 | state 11 | Text (4.5:1, on the state background too) |
| `state-…-solid` | state 9 | state 9 | Dots, icons, strong pills (3:1) |

The ratios hold on all five surfaces. `proposed` takes its steps from the neutral ramp.

### shadcn/ui aliases

Stock shadcn components work unchanged. Watch one name: shadcn's `--accent` is a subtle hover fill, so it maps to `quiet`. Earshot's accent is `--primary`.

| Variable | Points at |
|---|---|
| `--background`, `--foreground` | `bg`, `text` |
| `--card`, `--card-foreground` | `surface`, `text` |
| `--popover`, `--popover-foreground` | `surface-raised`, `text` |
| `--primary`, `--primary-foreground` | `accent`, `on-accent` |
| `--secondary`, `--secondary-foreground` | `quiet`, `text` |
| `--muted`, `--muted-foreground` | `quiet`, `text-muted` |
| `--accent`, `--accent-foreground` | `quiet`, `text` |
| `--destructive` | `state-failed-text` |
| `--border`, `--input`, `--ring` | `border`, `border-strong`, `focus-ring` |

## Everything in tokens.css

| Variables | From |
|---|---|
| `--es-{neutral,accent,cord,conflict,synced,failed}-{1…12}` | The ramps |
| `--es-<semantic name>`, `--<shadcn name>` | The tables above |
| `--es-elevation-{1,2}` | A hard 6px lower edge for plates, and the same edge with a soft shadow for what floats |
| `--es-font-{sans,mono}` | Instrument Sans for everything people read; the device's typewriter face for codes only |
| `--es-font-weight-{regular,medium,bold}` | 450, 600, 700 |
| `--es-font-width-{regular,heading}` | 100 and 75 percent, for `font-stretch` |
| `--es-font-size-N`, `--es-font-line-height-N` | 13/18, 15/21 and 17/26 (body), 19/28, 21/30, 24/31, 30/30, 36/35, 48/46, 60/56, 72/67, 96/89, in rem |
| `--es-font-tracking-{30…96}` | −0.018em for headings, in rem |
| `--es-space-N` | A 4px grid: `N × 4px` |
| `--es-radius-{sm,md,lg,xl,2xl,full}` | 4, 5, 7 (buttons and fields), 10 (plates), 14, 9999px |
| `--es-duration-{fast,medium,slow}`, `--es-easing-{standard,exit}` | 120/180/240ms; `cubic-bezier(0.2, 0, 0, 1)` and `cubic-bezier(0.4, 0, 1, 1)` |
| `--es-size-control-{sm,md,lg}`, `--es-size-target-min` | 32, 40, 46px; 24px minimum target |

The light theme sits on `:root` and `[data-theme="light"]`, the dark theme on `[data-theme="dark"]`, and `@media (prefers-color-scheme: dark)` applies dark to `:root:not([data-theme="light"])`. Either theme can be set on any element, so a page can show both side by side. Under `prefers-reduced-motion`, every duration is capped at `--es-duration-reduced` (120ms), and animations should become opacity fades.

The DTCG typography composites (`type.13` to `type.96`) are in the token files and `tokens.json`; CSS gets their parts, since one custom property can't hold a whole text style.

## Why not Style Dictionary

The spec suggested Style Dictionary 5.8. It reads top-level DTCG 2025.10 color objects correctly, falling back to `hex` when a color is outside sRGB, but the rest didn't fit:

- Colors nested in composite tokens, like shadow colors, come out as raw `oklch()` strings, with no gamut mapping and no hex fallback.
- Typography composites become the `font` shorthand and drop `letterSpacing`.
- The output needs theme blocks, a `prefers-color-scheme` block, P3 overrides for only the out-of-gamut colors, and unprefixed shadcn names. Each needs a custom format, transform, or name hook.

That's the whole builder written as plugins, plus Style Dictionary's dependencies (Prettier, chalk, tinycolor2, and a second colorjs.io). `src/css.ts` does the same job in about 250 lines, and its output is byte-for-byte deterministic.

## Tests

`pnpm --filter @earshot/tokens test` runs Vitest:

- **Contrast**: every pair a component uses, on every surface, in both themes, for the default inputs and for others far from them. Ratios are WCAG 2.1, computed with colorjs.io on the hex values and again with the P3 overrides applied. APCA Lc is attached to each test for information.
- **Gamut**: every sRGB value in `tokens.css` is in gamut, every P3 override is inside P3 and outside sRGB, and every `hex` is the CSS Color 4 mapping of its `components`.
- **Determinism**: the same inputs give byte-identical CSS, token files, and JSON, and the committed token files match a fresh run.
- **Behavior**: the contrast slider, the page's range, ramp order, the cord's distance from every state, the accent solver, the contrast guard, the shadcn mapping, and the CSS structure.
