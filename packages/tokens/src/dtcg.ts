// DTCG 2025.10 token types, Earshot's hand-written tokens, and the generated theme files.
import { round, type Swatch } from "./color";
import {
  type AliasTarget,
  type Mode,
  RAMP_NAMES,
  type RampRef,
  SEMANTIC_NAMES,
  type SemanticName,
  SHADCN_NAMES,
  type ShadcnName,
  STATE_NAMES,
  STATE_ROLES,
  STEPS,
  type StateName,
  type StateRole,
  stepOf,
  type Theme,
  type ThemeInputs,
  type ThemeMode,
  validateInputs,
} from "./generate";

/** A reference to another token by its path, for example `{color.neutral.1}`. */
export type DtcgReference = `{${string}}`;

export interface DtcgColor {
  readonly colorSpace: "oklch";
  readonly components: readonly [number, number, number];
  readonly alpha?: number;
  /** The sRGB fallback, gamut-mapped when `components` is wider than sRGB. */
  readonly hex: string;
}

export interface DtcgDimension {
  readonly value: number;
  readonly unit: "px" | "rem";
}

export interface DtcgDuration {
  readonly value: number;
  readonly unit: "ms" | "s";
}

export type DtcgCubicBezier = readonly [number, number, number, number];

export interface DtcgShadow {
  readonly color: DtcgColor | DtcgReference;
  readonly offsetX: DtcgDimension;
  readonly offsetY: DtcgDimension;
  readonly blur: DtcgDimension;
  readonly spread: DtcgDimension;
  readonly inset?: boolean;
}

export interface DtcgTypography {
  readonly fontFamily: readonly string[] | DtcgReference;
  readonly fontSize: DtcgDimension | DtcgReference;
  readonly fontWeight: number | DtcgReference;
  readonly letterSpacing: DtcgDimension | DtcgReference;
  /** Line height as a multiple of the font size. */
  readonly lineHeight: number;
}

interface TokenOf<Type extends string, Value> {
  readonly $type: Type;
  readonly $value: Value | DtcgReference;
  readonly $description?: string;
  readonly $extensions?: Readonly<Record<string, unknown>>;
}

export type DtcgToken =
  | TokenOf<"color", DtcgColor>
  | TokenOf<"dimension", DtcgDimension>
  | TokenOf<"duration", DtcgDuration>
  | TokenOf<"cubicBezier", DtcgCubicBezier>
  | TokenOf<"fontFamily", string | readonly string[]>
  | TokenOf<"fontWeight", number>
  | TokenOf<"number", number>
  | TokenOf<"shadow", DtcgShadow | readonly DtcgShadow[]>
  | TokenOf<"typography", DtcgTypography>;

export type DtcgTokenType = DtcgToken["$type"];
type TokenOfType<Type extends DtcgTokenType> = Extract<DtcgToken, { $type: Type }>;

export interface DtcgGroup {
  readonly [name: string]: DtcgToken | DtcgGroup;
}

/** One `*.tokens.json` file: its root `$description` and `$extensions`, plus its groups. */
export interface DtcgFile {
  readonly description: string;
  readonly extensions?: Readonly<Record<string, unknown>>;
  readonly tokens: DtcgGroup;
}

export const SHARED_FILE_NAMES = ["typography", "space", "radius", "motion", "size"] as const;
export const TOKEN_FILE_NAMES = ["light", "dark", ...SHARED_FILE_NAMES] as const;
export type TokenFileName = (typeof TOKEN_FILE_NAMES)[number];
export type TokenFiles = Readonly<Record<TokenFileName, DtcgFile>>;

export function isReference(value: unknown): value is DtcgReference {
  return typeof value === "string" && /^\{[^{}]+\}$/.test(value);
}

export function isToken(node: DtcgToken | DtcgGroup): node is DtcgToken {
  return "$value" in node;
}

// ─── Hand-written tokens ────────────────────────────────────────────────────────────────

const px = (value: number): DtcgDimension => ({ value, unit: "px" });
/** A pixel size in rem, so that text follows the size people set in their browser. */
const rem = (pixels: number): DtcgDimension => ({ value: round(pixels / 16, 4), unit: "rem" });

function token<Type extends DtcgTokenType>(
  $type: Type,
  $value: TokenOfType<Type>["$value"],
  $description?: string,
): TokenOfType<Type> {
  return (
    $description === undefined ? { $type, $value } : { $type, $value, $description }
  ) as TokenOfType<Type>;
}

function keyed<const Key extends string | number, Value>(
  keys: readonly Key[],
  make: (key: Key) => Value,
): Record<Key, Value> {
  return Object.fromEntries(keys.map((key) => [key, make(key)])) as Record<Key, Value>;
}

/** Font size and line height in px. 15/21 and 17/26 are body text; 30 and up is for headings. */
export const TYPE_SCALE = [
  [13, 18],
  [15, 21],
  [17, 26],
  [19, 28],
  [21, 30],
  [24, 31],
  [30, 30],
  [36, 35],
  [48, 46],
  [60, 56],
  [72, 67],
  [96, 89],
] as const;
type TypeSize = (typeof TYPE_SCALE)[number][0];
type HeadingSize = Extract<TypeSize, 30 | 36 | 48 | 60 | 72 | 96>;

const HEADINGS_FROM = 30;
const HEADING_TRACKING = -0.018; // em
const TYPE_SIZES = TYPE_SCALE.map(([size]) => size);
const HEADING_SIZES = TYPE_SIZES.filter((size): size is HeadingSize => size >= HEADINGS_FROM);
const lineHeightOf = (size: TypeSize) => TYPE_SCALE.find(([s]) => s === size)?.[1] ?? size;

export const typographyTokens = {
  font: {
    sans: token(
      "fontFamily",
      ["Instrument Sans", "ui-sans-serif", "system-ui", "sans-serif"],
      "Everything people read. One variable font, with a weight and a width axis.",
    ),
    mono: token(
      "fontFamily",
      ["ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "monospace"],
      "Codes only, such as an API key or a request ID, in the device's own typewriter face.",
    ),
    weight: {
      regular: token("fontWeight", 450),
      medium: token("fontWeight", 600, "Labels, names, and buttons."),
      bold: token("fontWeight", 700, "Headings."),
    },
    width: {
      regular: token("number", 100, "Percent of the normal width, for font-stretch."),
      heading: token("number", 75, "Headings are bold and narrow."),
    },
    size: keyed(TYPE_SIZES, (size) => token("dimension", rem(size))),
    "line-height": keyed(TYPE_SIZES, (size) => token("dimension", rem(lineHeightOf(size)))),
    tracking: keyed(HEADING_SIZES, (size) => token("dimension", rem(size * HEADING_TRACKING))),
  },
  type: keyed(TYPE_SIZES, (size) => {
    const heading = size >= HEADINGS_FROM;
    return {
      ...token("typography", {
        fontFamily: "{font.sans}",
        fontSize: `{font.size.${size}}`,
        fontWeight: heading ? "{font.weight.bold}" : "{font.weight.regular}",
        letterSpacing: heading ? `{font.tracking.${size}}` : px(0),
        lineHeight: round(lineHeightOf(size) / size, 4),
      }),
      // DTCG's typography type has no width.
      $extensions: { earshot: { fontWidth: `{font.width.${heading ? "heading" : "regular"}}` } },
    };
  }),
} satisfies DtcgGroup;

/** A 4px grid. */
const SPACE_STEPS = [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24] as const;
export const spaceTokens = {
  space: keyed(SPACE_STEPS, (step) => token("dimension", px(step * 4))),
} satisfies DtcgGroup;

export const radiusTokens = {
  radius: {
    sm: token("dimension", px(4)),
    md: token("dimension", px(5)),
    lg: token("dimension", px(7), "Buttons and fields."),
    xl: token("dimension", px(10), "Plates: cards, panels, dialogs."),
    "2xl": token("dimension", px(14)),
    full: token("dimension", px(9999)),
  },
} satisfies DtcgGroup;

const ms = (value: number): DtcgDuration => ({ value, unit: "ms" });
export const motionTokens = {
  duration: {
    fast: token("duration", ms(120)),
    medium: token("duration", ms(180)),
    slow: token("duration", ms(240)),
    reduced: token(
      "duration",
      ms(120),
      "The cap under prefers-reduced-motion, where every animation becomes an opacity fade.",
    ),
  },
  easing: {
    standard: token("cubicBezier", [0.2, 0, 0, 1]),
    exit: token("cubicBezier", [0.4, 0, 1, 1]),
  },
} satisfies DtcgGroup;

export const sizeTokens = {
  size: {
    control: {
      sm: token("dimension", px(32)),
      md: token("dimension", px(40)),
      lg: token("dimension", px(46), "The main action of a screen."),
    },
    target: {
      min: token("dimension", px(24), "The smallest hit target (WCAG 2.5.8)."),
    },
  },
} satisfies DtcgGroup;

// ─── Generated theme tokens ─────────────────────────────────────────────────────────────

function colorValue(color: Swatch, alpha?: number): DtcgColor {
  const [l, c, h] = color.oklch;
  return alpha === undefined
    ? { colorSpace: "oklch", components: [l, c, h], hex: color.hex }
    : { colorSpace: "oklch", components: [l, c, h], alpha, hex: color.hex };
}

const rampPath = (ref: RampRef): DtcgReference => `{color.${ref.ramp}.${ref.step}}`;
const aliasPath = (target: AliasTarget): DtcgReference => `{semantic.${target.semantic}}`;

const SEMANTIC_DESCRIPTIONS: Readonly<Record<string, string>> = {
  bg: "The page.",
  surface: "Plates: cards, panels, fields. Lighter than the page in both themes.",
  "surface-raised": "Popovers, menus, dialogs, and toasts.",
  quiet: "Quiet buttons, chips, and hovered rows. Darker than the page and the plates.",
  well: "What is sunk into a plate or the page: sockets and tracks.",
  border: "Hairlines and dividers.",
  "border-strong": "Input borders and other component edges. At least 3:1 on every surface.",
  text: "Body text.",
  "text-muted": "Secondary text. At least 4.5:1 on every surface.",
  accent: "Primary actions: ink in light, the light text color in dark.",
  "accent-hover": "Hover state of accent.",
  "on-accent": "Text and icons on accent, as if cut out of it. At least 4.5:1.",
  "focus-ring": "Focus rings, in ink. At least 3:1 on every surface.",
  cord: "The red cord: these words caused this. Never anything else. At least 3:1 on every surface.",
};

const STATE_LABELS: Readonly<Record<StateName, string>> = {
  proposed: "Proposed (quiet ink)",
  conflict: "Conflict (amber)",
  synced: "Synced (green)",
  failed: "Failed (violet)",
};

const STATE_ROLE_LABELS: Readonly<Record<StateRole, string>> = {
  bg: "soft background",
  border: "border",
  text: "text, at least 4.5:1 on its soft background and on every surface",
  solid: "solid fill for dots, icons, and strong pills, at least 3:1 on every surface",
};

function semanticDescription(name: SemanticName): string {
  for (const state of STATE_NAMES) {
    for (const role of STATE_ROLES) {
      if (name === `state-${state}-${role}`)
        return `${STATE_LABELS[state]}: ${STATE_ROLE_LABELS[role]}.`;
    }
  }
  return SEMANTIC_DESCRIPTIONS[name] ?? "";
}

const SHADCN_DESCRIPTIONS: Partial<Record<ShadcnName, string>> = {
  primary: "Earshot's accent.",
  accent: "shadcn's subtle hover fill, not the brand color. That's --primary.",
};

function shadow(
  color: DtcgColor,
  [x, y, blur, spread]: readonly [number, number, number, number],
): DtcgShadow {
  return { color, offsetX: px(x), offsetY: px(y), blur: px(blur), spread: px(spread) };
}

/**
 * A plate has thickness, not a glow: a hard edge below it, with no blur. What floats over the page
 * also casts a soft shadow, so it reads as lifted off.
 */
function elevationTokens(theme: ThemeMode): DtcgGroup {
  const light = theme.mode === "light";
  const black: Swatch = { oklch: [0, 0, 0], hex: "#000000" };
  const shade = (alpha: number) =>
    colorValue(light ? stepOf(theme.ramps.neutral, 12) : black, alpha);
  const edge = shadow(shade(light ? 0.17 : 0.34), [0, 6, 0, 0]);
  return {
    "1": token("shadow", edge, "Plates: cards and panels."),
    "2": token(
      "shadow",
      [edge, shadow(shade(light ? 0.3 : 0.5), [0, 16, 32, -4])],
      "Popovers, menus, dialogs, and toasts.",
    ),
  };
}

/** The DTCG tokens for one mode: ramps, the semantic layer, shadcn aliases, and elevation. */
export function themeTokens(theme: ThemeMode): DtcgGroup {
  return {
    color: keyed(RAMP_NAMES, (ramp) =>
      keyed(STEPS, (step) => token("color", colorValue(stepOf(theme.ramps[ramp], step)))),
    ),
    semantic: keyed(SEMANTIC_NAMES, (name) =>
      token("color", rampPath(theme.semantic[name]), semanticDescription(name)),
    ),
    shadcn: keyed(SHADCN_NAMES, (name) =>
      token("color", aliasPath(theme.shadcn[name]), SHADCN_DESCRIPTIONS[name]),
    ),
    elevation: elevationTokens(theme),
  };
}

const REGENERATE = "Generated by `pnpm --filter @earshot/tokens theme`. Don't edit by hand.";

function themeFile(theme: ThemeMode, inputs: ThemeInputs): DtcgFile {
  return {
    description: `Earshot's ${theme.mode} theme: color ramps, the semantic layer, shadcn/ui aliases, and elevation. ${REGENERATE}`,
    extensions: { earshot: { mode: theme.mode, inputs } },
    tokens: themeTokens(theme),
  };
}

function sharedFile(what: string, tokens: DtcgGroup): DtcgFile {
  return { description: `Earshot's ${what}. Hand-written in src/dtcg.ts. ${REGENERATE}`, tokens };
}

/** Every `tokens/*.tokens.json` file for a theme, keyed by file name. */
export function tokenFiles(theme: Theme): TokenFiles {
  return {
    light: themeFile(theme.light, theme.inputs),
    dark: themeFile(theme.dark, theme.inputs),
    typography: sharedFile(
      "type: families, weights, widths, the type scale, and heading tracking",
      typographyTokens,
    ),
    space: sharedFile("spacing, on a 4px grid", spaceTokens),
    radius: sharedFile("corner radii", radiusTokens),
    motion: sharedFile("motion durations and easings", motionTokens),
    size: sharedFile("control heights and the minimum hit target", sizeTokens),
  };
}

/** The theme inputs a generated theme file records in `$extensions.earshot.inputs`. */
export function themeInputsOf(file: DtcgFile): ThemeInputs {
  const earshot = file.extensions?.earshot;
  const inputs = isObject(earshot) ? earshot.inputs : undefined;
  if (
    !isObject(inputs) ||
    !isObject(inputs.base) ||
    !isObject(inputs.accent) ||
    !isObject(inputs.page)
  ) {
    throw new Error("token file has no $extensions.earshot.inputs");
  }
  const { base, accent, page } = inputs;
  return validateInputs({
    base: { hue: Number(base.hue), chroma: Number(base.chroma) },
    accent: { l: Number(accent.l), c: Number(accent.c), h: Number(accent.h) },
    contrast: Number(inputs.contrast),
    page: { light: Number(page.light), dark: Number(page.dark) },
  });
}

/** The mode a generated theme file records in `$extensions.earshot.mode`. */
export function themeModeOf(file: DtcgFile): Mode | undefined {
  const earshot = file.extensions?.earshot;
  const mode = isObject(earshot) ? earshot.mode : undefined;
  return mode === "light" || mode === "dark" ? mode : undefined;
}

// ─── Reading and writing ────────────────────────────────────────────────────────────────

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function serializeTokenFile(file: DtcgFile): string {
  const root = file.extensions
    ? { $description: file.description, $extensions: file.extensions, ...file.tokens }
    : { $description: file.description, ...file.tokens };
  return `${formatJson(root)}\n`;
}

export function parseTokenFile(text: string): DtcgFile {
  const data: unknown = JSON.parse(text);
  if (!isObject(data) || typeof data.$description !== "string") {
    throw new Error("not a token file: the root needs a $description");
  }
  const { $description, $extensions, ...tokens } = data;
  return isObject($extensions)
    ? { description: $description, extensions: $extensions, tokens: tokens as DtcgGroup }
    : { description: $description, tokens: tokens as DtcgGroup };
}

const LINE_WIDTH = 100;

/**
 * JSON laid out the way Biome formats it, so generated files pass `pnpm check` untouched:
 * objects always expanded, arrays of scalars on one line when they fit in 100 columns.
 */
export function formatJson(value: unknown, depth = 0, column = 0, trailing = 0): string {
  const inner = "  ".repeat(depth + 1);
  const outer = "  ".repeat(depth);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    if (value.every((item) => item === null || typeof item !== "object")) {
      const inline = `[${value.map((item) => JSON.stringify(item)).join(", ")}]`;
      if (column + inline.length + trailing <= LINE_WIDTH) return inline;
    }
    const items = value.map(
      (item, i) => inner + formatJson(item, depth + 1, inner.length, i < value.length - 1 ? 1 : 0),
    );
    return `[\n${items.join(",\n")}\n${outer}]`;
  }
  if (isObject(value)) {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    if (entries.length === 0) return "{}";
    const lines = entries.map(([key, item], i) => {
      const head = `${inner}${JSON.stringify(key)}: `;
      return head + formatJson(item, depth + 1, head.length, i < entries.length - 1 ? 1 : 0);
    });
    return `{\n${lines.join(",\n")}\n${outer}}`;
  }
  return JSON.stringify(value);
}
