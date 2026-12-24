// The theme generator: four inputs in, two complete themes out.
import { normalizeHue, round, type Swatch, swatch, worstContrast } from "./color";

export interface ThemeInputs {
  /** Hue (degrees) and peak chroma of the neutral ramp. */
  readonly base: { readonly hue: number; readonly chroma: number };
  /** The brand color, in OKLCH. */
  readonly accent: { readonly l: number; readonly c: number; readonly h: number };
  /** 0–100: how far text and borders sit from their backgrounds. 50 leaves the curves as tuned. */
  readonly contrast: number;
  /** How light the page is in each theme, in OKLCH: 1 is white, 0 is black. */
  readonly page: { readonly light: number; readonly dark: number };
}

/**
 * A green faceplate, pale by day and deep at night, and ink on it. That leaves red for the cord
 * and the other colors for the states (docs/adr/0081).
 */
export const DEFAULT_INPUTS: ThemeInputs = {
  base: { hue: 164, chroma: 0.062 },
  accent: { l: 0.258, c: 0.042, h: 166 },
  contrast: 50,
  page: { light: 0.89, dark: 0.28 },
};

/** The page needs room on both sides: for a plate that is lighter, and a well that is darker. */
export const PAGE_RANGE: Readonly<Record<Mode, readonly [min: number, max: number]>> = {
  light: [0.86, 0.92],
  dark: [0.22, 0.31],
};

export const MODES = ["light", "dark"] as const;
export type Mode = (typeof MODES)[number];

export const STEPS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;
export type Step = (typeof STEPS)[number];

export const STATE_NAMES = ["proposed", "conflict", "synced", "failed"] as const;
export type StateName = (typeof STATE_NAMES)[number];

/**
 * The states that have a color sit at a fixed hue, whatever the inputs. A proposal has none: it
 * waits, in quiet ink. A failure is violet, not red, because red already says something else; a
 * hue closer to pink would turn red for people with tritanopia.
 */
export const STATE_HUES = { conflict: 72, synced: 154, failed: 306 } as const satisfies Partial<
  Record<StateName, number>
>;
export type ColoredState = keyof typeof STATE_HUES;
export const COLORED_STATES = Object.keys(STATE_HUES) as readonly ColoredState[];

/**
 * The cord: the one red, whatever the inputs. It runs from a rep's words to the change they
 * caused, and red never means anything else.
 */
export const CORD: Readonly<Record<Mode, ThemeInputs["accent"]>> = {
  light: { l: 0.56, c: 0.195, h: 32 },
  dark: { l: 0.713, c: 0.182, h: 33 },
};

export const RAMP_NAMES = ["neutral", "accent", "cord", "conflict", "synced", "failed"] as const;
export type RampName = (typeof RAMP_NAMES)[number];

/** Twelve swatches; index 0 is step 1. */
export type Ramp = readonly Swatch[];

/**
 * Lightness of each step (index 0 is step 1), as tuned for the default page and before `contrast`.
 * Every ramp in a mode uses this curve; the accent and the cord then pin their solids (steps 9–10)
 * to their own lightness.
 *
 * Step jobs: 1–5 surfaces, with the page on step 3 · 6–8 borders (subtle, default, strong) ·
 * 9–10 solid fills · 11–12 text (muted, default). A curve runs toward the text, so the plate, which
 * is lighter than the page in both themes, is step 1 in light and step 4 in dark.
 */
export const LIGHTNESS: Readonly<Record<Mode, readonly number[]>> = {
  light: [0.963, 0.927, 0.89, 0.85, 0.834, 0.775, 0.66, 0.535, 0.51, 0.47, 0.42, 0.258],
  dark: [0.235, 0.248, 0.28, 0.373, 0.405, 0.46, 0.56, 0.69, 0.72, 0.76, 0.825, 0.955],
};

/** The steps something can sit on. They move together with the page. */
export const SURFACE_STEPS = [1, 2, 3, 4, 5] as const satisfies readonly Step[];

/** How far `contrast` moves each step away from (100) or toward (0) the background. */
const CONTRAST_REACH = [0, 0, 0, 0, 0, 0.02, 0.04, 0.02, 0, 0, 0.04, 0.06] as const;

/**
 * Neutral chroma as a share of the base chroma. It follows the lightness, so every surface looks
 * equally green: full on the dark theme's plate, and less toward white and toward black.
 */
const NEUTRAL_CHROMA: Readonly<Record<Mode, readonly number[]>> = {
  light: [0.18, 0.27, 0.37, 0.47, 0.5, 0.56, 0.62, 0.66, 0.66, 0.66, 0.66, 0.68],
  dark: [0.63, 0.68, 0.76, 1, 1, 0.97, 0.89, 0.8, 0.73, 0.68, 0.63, 0.29],
};

/** Accent, cord and state chroma as a share of their own: full on the solids, tapered at both ends. */
const COLOR_CHROMA = [0.1, 0.18, 0.3, 0.4, 0.5, 0.6, 0.72, 0.86, 1, 1, 0.9, 0.5] as const;

/** Peak chroma of the state ramps before gamut mapping. sRGB trims it per hue; P3 keeps more. */
export const STATE_CHROMA = 0.16;

/**
 * A dark accent can't be a button on a dark background, so in the dark theme the accent's
 * lightness becomes max(L, 1.213 − L): ink at 0.258 turns into the dark theme's text at 0.955,
 * while accents from 0.607 up keep their lightness. The further it moves, the more chroma it
 * gives up, or light ink would glow. Both mappings are continuous, so a slider never jumps.
 */
const ACCENT_MIRROR = 1.213;
const MIRROR_FADE = 0.8;

const TEXT_CONTRAST = 4.5;
const NON_TEXT_CONTRAST = 3;
const SOLVE_STEP = 0.005;

/**
 * The contrast that strong borders, solid fills, and text need on every surface (WCAG 1.4.11 and
 * 1.4.3), by step.
 */
const MIN_CONTRAST: Readonly<Partial<Record<Step, number>>> = {
  8: NON_TEXT_CONTRAST,
  9: NON_TEXT_CONTRAST,
  10: NON_TEXT_CONTRAST,
  11: TEXT_CONTRAST,
  12: TEXT_CONTRAST,
};

export const STATE_ROLES = ["bg", "border", "text", "solid"] as const;
export type StateRole = (typeof STATE_ROLES)[number];

export const SEMANTIC_NAMES = [
  "bg",
  "surface",
  "surface-raised",
  "quiet",
  "well",
  "border",
  "border-strong",
  "text",
  "text-muted",
  "accent",
  "accent-hover",
  "on-accent",
  "focus-ring",
  "cord",
  ...STATE_NAMES.flatMap((state) => STATE_ROLES.map((role) => `state-${state}-${role}` as const)),
] as const;
export type SemanticName = (typeof SEMANTIC_NAMES)[number];

export interface RampRef {
  readonly ramp: RampName;
  readonly step: Step;
}

/** A semantic token: the ramp step it points at, plus that step's color. */
export interface SemanticColor extends RampRef, Swatch {}

/** shadcn/ui variables point at a semantic token. */
export interface AliasTarget {
  readonly semantic: SemanticName;
}

export const SHADCN_NAMES = [
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "accent",
  "accent-foreground",
  "destructive",
  "border",
  "input",
  "ring",
] as const;
export type ShadcnName = (typeof SHADCN_NAMES)[number];

const SHADCN: Readonly<Record<ShadcnName, AliasTarget>> = {
  background: { semantic: "bg" },
  foreground: { semantic: "text" },
  card: { semantic: "surface" },
  "card-foreground": { semantic: "text" },
  popover: { semantic: "surface-raised" },
  "popover-foreground": { semantic: "text" },
  primary: { semantic: "accent" },
  "primary-foreground": { semantic: "on-accent" },
  secondary: { semantic: "quiet" },
  "secondary-foreground": { semantic: "text" },
  muted: { semantic: "quiet" },
  "muted-foreground": { semantic: "text-muted" },
  // In shadcn, --accent is the subtle hover fill of menus and ghost buttons, not a brand color.
  accent: { semantic: "quiet" },
  "accent-foreground": { semantic: "text" },
  // shadcn uses --destructive as text (on the page and on its own 10% tint), so it maps to the
  // failed state's text color, which must clear 4.5:1, not to the 3:1 solid.
  destructive: { semantic: "state-failed-text" },
  border: { semantic: "border" },
  input: { semantic: "border-strong" },
  ring: { semantic: "focus-ring" },
};

/**
 * Which step does which job. A plate is lighter than the page in both themes, and a quiet fill and
 * a well are darker than both, so a button reads the same on a plate as on the page.
 */
type StepRole = "bg" | "surface" | "surface-raised" | "quiet" | "well";
const ROLE_STEPS: Readonly<Record<Mode, Readonly<Record<StepRole, Step>>>> = {
  light: { bg: 3, surface: 1, "surface-raised": 1, quiet: 4, well: 5 },
  dark: { bg: 3, surface: 4, "surface-raised": 5, quiet: 2, well: 1 },
};

export interface ThemeMode {
  readonly mode: Mode;
  readonly ramps: Readonly<Record<RampName, Ramp>>;
  readonly semantic: Readonly<Record<SemanticName, SemanticColor>>;
  readonly shadcn: Readonly<Record<ShadcnName, AliasTarget>>;
}

export interface Theme {
  readonly inputs: ThemeInputs;
  readonly light: ThemeMode;
  readonly dark: ThemeMode;
}

export function generateTheme(inputs: ThemeInputs = DEFAULT_INPUTS): Theme {
  const checked = validateInputs(inputs);
  return { inputs: checked, light: buildMode("light", checked), dark: buildMode("dark", checked) };
}

/** One mode's lightness curve: `page` moves the surfaces, `contrast` the borders and the text. */
export function lightnessCurve(
  mode: Mode,
  { page, contrast }: Pick<ThemeInputs, "page" | "contrast">,
): number[] {
  const shift = page[mode] - DEFAULT_INPUTS.page[mode];
  const push = (contrast - 50) / 50; // −1: toward the background · +1: away from it
  const away = mode === "light" ? -1 : 1;
  return LIGHTNESS[mode].map((l, i) => {
    const moved = i < SURFACE_STEPS.length ? l + shift : l + away * push * (CONTRAST_REACH[i] ?? 0);
    return round(Math.min(1, Math.max(0, moved)), 4);
  });
}

export function stepOf(ramp: Ramp, step: Step): Swatch {
  const color = ramp[step - 1];
  if (!color) throw new Error(`ramp has no step ${step}`);
  return color;
}

/** Throws a RangeError for out-of-range inputs; returns them with hues normalized to 0–360. */
export function validateInputs(inputs: ThemeInputs): ThemeInputs {
  const { base, accent, contrast, page } = inputs;
  check("base hue", base.hue, -Infinity, Infinity);
  check("base chroma", base.chroma, 0, 0.4);
  check("accent lightness", accent.l, 0, 1);
  check("accent chroma", accent.c, 0, 0.4);
  check("accent hue", accent.h, -Infinity, Infinity);
  check("contrast", contrast, 0, 100);
  for (const mode of MODES) check(`${mode} page lightness`, page[mode], ...PAGE_RANGE[mode]);
  return {
    base: { hue: normalizeHue(base.hue), chroma: base.chroma },
    accent: { l: accent.l, c: accent.c, h: normalizeHue(accent.h) },
    contrast,
    page: { light: page.light, dark: page.dark },
  };
}

function check(name: string, value: number, min: number, max: number): void {
  if (!Number.isFinite(value) || value < min || value > max) {
    const range = Number.isFinite(min) ? ` from ${min} to ${max}` : "";
    throw new RangeError(`${name} must be a finite number${range}, got ${value}`);
  }
}

/** Walks lightness from `start` in 0.005 steps until `accept` passes or the range ends. */
function walkLightness(
  start: number,
  direction: 1 | -1,
  chroma: number,
  hue: number,
  accept: (color: Swatch) => boolean,
): { l: number; color: Swatch; nudges: number } {
  for (let nudges = 0; ; nudges++) {
    const l = Math.min(1, Math.max(0, start + direction * nudges * SOLVE_STEP));
    const color = swatch(l, chroma, hue);
    if (accept(color) || l === 0 || l === 1) return { l, color, nudges };
  }
}

function buildMode(mode: Mode, inputs: ThemeInputs): ThemeMode {
  const { base, accent: ink } = inputs;
  const curve = lightnessCurve(mode, inputs);
  const lightness = (step: Step) => curve[step - 1] ?? 0;
  const neutralChroma = (step: Step) => base.chroma * (NEUTRAL_CHROMA[mode][step - 1] ?? 0);
  const surfaces = SURFACE_STEPS.map((step) =>
    swatch(lightness(step), neutralChroma(step), base.hue),
  );

  // The curves clear every minimum for the default inputs. For the rest of the input space, such
  // as a low `contrast`, a step that got too close to the surfaces moves away from them until it
  // passes.
  const makeRamp = (hue: number, chroma: (step: Step) => number, solid = lightness(9)): Swatch[] =>
    STEPS.map((step) => {
      const start = lightness(step) + (step === 9 || step === 10 ? solid - lightness(9) : 0);
      const min = MIN_CONTRAST[step] ?? 0;
      const passes = (color: Swatch) => surfaces.every((on) => worstContrast(color, on) >= min);
      return walkLightness(start, mode === "light" ? -1 : 1, chroma(step), hue, passes).color;
    });
  const colorRamp = (peak: number, hue: number, solid?: number) =>
    makeRamp(hue, (step) => peak * (COLOR_CHROMA[step - 1] ?? 0), solid);

  const neutral = makeRamp(base.hue, neutralChroma);
  const solids = solveAccent(mode, ink, neutral);
  const accent = colorRamp(ink.c, ink.h);
  accent[8] = solids.solid;
  accent[9] = solids.hover;
  const cord = CORD[mode];

  const ramps: Record<RampName, Ramp> = {
    neutral,
    accent,
    cord: colorRamp(cord.c, cord.h, cord.l),
    conflict: colorRamp(STATE_CHROMA, STATE_HUES.conflict),
    synced: colorRamp(STATE_CHROMA, STATE_HUES.synced),
    failed: colorRamp(STATE_CHROMA, STATE_HUES.failed),
  };
  const refs = semanticRefs(mode, solids.onAccent);
  const semantic = Object.fromEntries(
    SEMANTIC_NAMES.map((name) => {
      const ref = refs[name];
      return [name, { ...ref, ...stepOf(ramps[ref.ramp], ref.step) }];
    }),
  ) as Record<SemanticName, SemanticColor>;

  return { mode, ramps, semantic, shadcn: SHADCN };
}

interface AccentSolids {
  solid: Swatch;
  hover: Swatch;
  /** The neutral step the accent's text uses: the page's, or 12 (the text color). */
  onAccent: Step;
}

/**
 * Pins the accent's solid fill (step 9) to the accent's own lightness, then nudges it, in
 * 0.005 steps, just far enough for its text to reach 4.5:1 on sRGB and P3 screens alike. The
 * text is the page or the text color of the same mode, whichever needs the smaller nudge, so an
 * ink button's words look cut out of it.
 */
function solveAccent(mode: Mode, accent: ThemeInputs["accent"], neutral: Ramp): AccentSolids {
  const target = mode === "light" ? accent.l : Math.max(accent.l, ACCENT_MIRROR - accent.l);
  const chroma = accent.c * (1 - MIRROR_FADE * (target - accent.l));
  const candidates = ([ROLE_STEPS[mode].bg, 12] as const).map((step) => {
    const text = stepOf(neutral, step);
    const direction = text.oklch[0] > target ? -1 : 1;
    const accepts = (color: Swatch) => worstContrast(text, color) >= TEXT_CONTRAST;
    const { l, color, nudges } = walkLightness(target, direction, chroma, accent.h, accepts);
    return { step, text, l, solid: color, nudges, ratio: worstContrast(text, color) };
  });
  const [first, second] = candidates;
  if (!first || !second) throw new Error("unreachable: two on-accent candidates");
  const best =
    first.nudges < second.nudges || (first.nudges === second.nudges && first.ratio >= second.ratio)
      ? first
      : second;

  // Hover moves the way the curve's own step 10 does (darker in light, lighter in dark), or
  // the other way when that would leave the range or drop the text below 4.5:1.
  const move = (LIGHTNESS[mode][9] ?? 0) - (LIGHTNESS[mode][8] ?? 0);
  let hover = best.solid;
  for (const delta of [move, -move]) {
    const l = best.l + delta;
    if (l < 0.05 || l > 0.98) continue;
    const candidate = swatch(l, chroma, accent.h);
    if (worstContrast(best.text, candidate) >= TEXT_CONTRAST) {
      hover = candidate;
      break;
    }
  }
  return { solid: best.solid, hover, onAccent: best.step };
}

function semanticRefs(mode: Mode, onAccent: Step): Record<SemanticName, RampRef> {
  const neutral = (step: Step): RampRef => ({ ramp: "neutral", step });
  const roles = ROLE_STEPS[mode];
  const stateSteps: Readonly<Record<StateRole, Step>> = {
    // A tint: between the page and the plate by day, and just below the page at night.
    bg: 2,
    border: 7,
    text: 11,
    solid: 9,
  };
  const states = Object.fromEntries(
    STATE_NAMES.flatMap((state) =>
      STATE_ROLES.map((role) => [
        `state-${state}-${role}`,
        { ramp: state === "proposed" ? "neutral" : state, step: stateSteps[role] },
      ]),
    ),
  ) as Record<`state-${StateName}-${StateRole}`, RampRef>;
  return {
    bg: neutral(roles.bg),
    surface: neutral(roles.surface),
    "surface-raised": neutral(roles["surface-raised"]),
    quiet: neutral(roles.quiet),
    well: neutral(roles.well),
    border: neutral(6),
    "border-strong": neutral(8),
    text: neutral(12),
    "text-muted": neutral(11),
    accent: { ramp: "accent", step: 9 },
    "accent-hover": { ramp: "accent", step: 10 },
    "on-accent": neutral(onAccent),
    // Ink, whatever the accent: a ring has to show on every surface.
    "focus-ring": neutral(12),
    cord: { ramp: "cord", step: 9 },
    ...states,
  };
}
