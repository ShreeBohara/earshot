import Color from "colorjs.io";
import { describe, expect, it } from "vitest";
import {
  CONTRAST_PAIRS,
  isWideGamut,
  MODES,
  type SemanticName,
  STATE_NAMES,
  type Swatch,
} from "../src";
import { p3Css } from "../src/color";
import { INPUT_SET_NAMES, themeFor } from "./inputs";

// Spelled out again rather than read from CONTRAST_PAIRS: 4.5:1 for text (WCAG 1.4.3), 3:1 for
// non-text UI (WCAG 1.4.11), each on everything it can sit on.
type Pair = readonly [fg: SemanticName, bg: SemanticName, min: number];
const everywhere = (fg: SemanticName, min: number): Pair[] =>
  (["bg", "surface", "surface-raised", "quiet", "well"] as const).map((bg) => [fg, bg, min]);
const PAIRS: readonly Pair[] = [
  ...everywhere("text", 4.5),
  ...everywhere("text-muted", 4.5),
  ["on-accent", "accent", 4.5],
  ["on-accent", "accent-hover", 4.5],
  ...everywhere("border-strong", 3),
  ...everywhere("focus-ring", 3),
  ...everywhere("cord", 3),
  ...STATE_NAMES.flatMap((state): Pair[] => [
    [`state-${state}-text`, `state-${state}-bg`, 4.5],
    ...everywhere(`state-${state}-text`, 4.5),
    ...everywhere(`state-${state}-solid`, 3),
  ]),
];

const cases = INPUT_SET_NAMES.flatMap((set) =>
  MODES.flatMap((mode) => PAIRS.map(([fg, bg, min]) => ({ set, mode, fg, bg, min }))),
);

/** What an sRGB screen shows: the hex. */
const onSrgb = (swatch: Swatch) => new Color(swatch.hex);
/** What a P3 screen shows: the emitted P3 override when there is one, else the hex. */
const onP3 = (swatch: Swatch) =>
  isWideGamut(swatch.oklch) ? new Color(p3Css(swatch.oklch)) : new Color(swatch.hex);

describe("WCAG 2.1 contrast, computed with colorjs.io", () => {
  // `it.for` (unlike `it.each`) passes the test context, for `annotate`.
  it.for(cases)(
    "$set · $mode · $fg on $bg ≥ $min:1",
    async ({ set, mode, fg, bg, min }, { annotate }) => {
      const theme = themeFor(set)[mode];
      const [text, background] = [theme.semantic[fg], theme.semantic[bg]];

      expect(onSrgb(text).contrast(onSrgb(background), "WCAG21")).toBeGreaterThanOrEqual(min);
      expect(onP3(text).contrast(onP3(background), "WCAG21")).toBeGreaterThanOrEqual(min);

      // APCA is reported for information only.
      const lc = onSrgb(background).contrast(onSrgb(text), "APCA");
      await annotate(`APCA Lc ${lc.toFixed(1)}`);
    },
  );
});

describe("how shadcn uses the aliases", () => {
  // shadcn's destructive variants put `text-destructive` on `bg-destructive/10`: the text color
  // at 10% opacity over what's behind it, which Tailwind composites in sRGB.
  it.for(INPUT_SET_NAMES.flatMap((set) => MODES.map((mode) => ({ set, mode }))))(
    "$set · $mode · destructive text on its own 10% tint ≥ 4.5:1",
    ({ set, mode }) => {
      const { semantic } = themeFor(set)[mode];
      const text = onSrgb(semantic["state-failed-text"]);
      for (const surface of ["bg", "surface"] as const) {
        const mix = { space: "srgb", outputSpace: "srgb" } as const;
        const tint = onSrgb(semantic[surface]).mix(text, 0.1, mix);
        expect(text.contrast(tint, "WCAG21"), surface).toBeGreaterThanOrEqual(4.5);
      }
    },
  );
});

it("the `theme` command checks the same pairs", () => {
  const listed = CONTRAST_PAIRS.map(({ fg, bg, min }) => `${fg} on ${bg} ${min}`);
  expect(listed.sort()).toEqual(PAIRS.map(([fg, bg, min]) => `${fg} on ${bg} ${min}`).sort());
});
