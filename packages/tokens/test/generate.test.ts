import { describe, expect, it } from "vitest";
import {
  COLORED_STATES,
  CORD,
  checkContrast,
  DEFAULT_INPUTS,
  generateTheme,
  LIGHTNESS,
  lightnessCurve,
  MODES,
  PAGE_RANGE,
  RAMP_NAMES,
  STATE_HUES,
  SURFACE_STEPS,
  type ThemeInputs,
} from "../src";
import { worstContrast } from "../src/color";
import { INPUT_SET_NAMES, themeFor } from "./inputs";

const REACH = [0, 0, 0, 0, 0, 0.02, 0.04, 0.02, 0, 0, 0.04, 0.06];
const hueGap = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
const curveAt = (mode: (typeof MODES)[number], inputs: Partial<ThemeInputs>) =>
  lightnessCurve(mode, { ...DEFAULT_INPUTS, ...inputs });

describe("lightness curves", () => {
  it("the default inputs leave the tuned curves untouched, with the page on step 3", () => {
    for (const mode of MODES) {
      expect(curveAt(mode, {})).toEqual(LIGHTNESS[mode]);
      expect(LIGHTNESS[mode][2]).toBe(DEFAULT_INPUTS.page[mode]);
    }
  });

  it("the page's depth moves the five surfaces together, and nothing else", () => {
    for (const mode of MODES) {
      for (const page of PAGE_RANGE[mode]) {
        const shift = page - DEFAULT_INPUTS.page[mode];
        curveAt(mode, { page: { ...DEFAULT_INPUTS.page, [mode]: page } }).forEach((l, i) => {
          const moved = i < SURFACE_STEPS.length ? shift : 0;
          expect(l, `${mode} step ${i + 1}`).toBeCloseTo((LIGHTNESS[mode][i] ?? 0) + moved, 6);
        });
      }
    }
  });

  it("contrast moves borders by up to 0.04 and text by up to 0.06, away from the background", () => {
    for (const mode of MODES) {
      const away = mode === "light" ? -1 : 1;
      const [at0, at50, at100] = [0, 50, 100].map((contrast) => curveAt(mode, { contrast }));
      at50?.forEach((l, i) => {
        const reach = REACH[i] ?? 0;
        expect(at100?.[i], `${mode} step ${i + 1} at 100`).toBeCloseTo(
          Math.min(1, l + away * reach),
          6,
        );
        expect(at0?.[i], `${mode} step ${i + 1} at 0`).toBeCloseTo(l - away * reach, 6);
      });
    }
  });

  it("every step stays in order, whatever the contrast and the page", () => {
    for (const mode of MODES) {
      for (const page of [...PAGE_RANGE[mode], DEFAULT_INPUTS.page[mode]]) {
        for (let contrast = 0; contrast <= 100; contrast += 10) {
          const curve = curveAt(mode, { contrast, page: { ...DEFAULT_INPUTS.page, [mode]: page } });
          for (let i = 1; i < curve.length; i++) {
            const [prev, next] = [curve[i - 1] ?? 0, curve[i] ?? 0];
            expect(
              mode === "light" ? next < prev : next > prev,
              `${mode} page ${page}, contrast ${contrast}: step ${i + 1}`,
            ).toBe(true);
          }
        }
      }
    }
  });
});

describe.each(INPUT_SET_NAMES)("ramps · %s", (set) => {
  const theme = themeFor(set);

  it("has twelve steps in every ramp, in both modes", () => {
    for (const mode of MODES) {
      for (const ramp of RAMP_NAMES)
        expect(theme[mode].ramps[ramp], `${mode} ${ramp}`).toHaveLength(12);
    }
  });

  // CSS Color 4 gamut mapping returns a clipped color within a deltaE OK of 0.02 of the
  // chroma-reduced one, so hue may turn a little where the request is far out of gamut. Measured
  // as a hue difference in OKLab (2·C·sin(Δh/2)), every step must stay inside that tolerance.
  it("keeps the cord and every state at its fixed hue, within the gamut mapping's tolerance", () => {
    for (const mode of MODES) {
      const hues = { cord: CORD[mode].h, ...STATE_HUES };
      for (const name of ["cord", ...COLORED_STATES] as const) {
        theme[mode].ramps[name].forEach(({ oklch: [, chroma, hue] }, i) => {
          const angle = (hueGap(hue, hues[name]) * Math.PI) / 180;
          expect(2 * chroma * Math.sin(angle / 2), `${mode} ${name} step ${i + 1}`).toBeLessThan(
            0.02,
          );
        });
      }
    }
  });

  it("puts the plate above the page, and the quiet fill and the well below it", () => {
    for (const mode of MODES) {
      const { semantic } = theme[mode];
      const [page] = semantic.bg.oklch;
      expect(semantic.surface.oklch[0], `${mode} plate`).toBeGreaterThan(page);
      expect(semantic["surface-raised"].oklch[0], `${mode} raised`).toBeGreaterThan(page);
      expect(semantic.quiet.oklch[0], `${mode} quiet`).toBeLessThan(page);
      expect(semantic.well.oklch[0], `${mode} well`).toBeLessThan(semantic.quiet.oklch[0]);
    }
  });
});

// Red means "these words caused this" and nothing else (docs/adr/0081).
describe("the cord's red", () => {
  it("is on the cord alone: no other role points at its ramp", () => {
    for (const mode of MODES) {
      const red = Object.entries(generateTheme()[mode].semantic).filter(
        ([, { ramp }]) => ramp === "cord",
      );
      expect(red.map(([name]) => name)).toEqual(["cord"]);
    }
  });

  it("is far from every state's hue", () => {
    for (const mode of MODES) {
      for (const state of COLORED_STATES) {
        expect(hueGap(STATE_HUES[state], CORD[mode].h), state).toBeGreaterThan(35);
      }
    }
  });
});

describe("accent", () => {
  it("is the text's own ink by default, with words in the page's color", () => {
    const theme = generateTheme();
    for (const mode of MODES) {
      const { accent, text, "on-accent": on } = theme[mode].semantic;
      accent.oklch.slice(0, 2).forEach((value, i) => {
        expect(value, `${mode} accent`).toBeCloseTo(text.oklch[i] ?? 0, 2);
      });
      expect(on, mode).toMatchObject({ ramp: "neutral", step: 3 });
    }
  });

  it("nudges a mid-lightness accent until its text reaches 4.5:1, hover included", () => {
    for (const l of [0.55, 0.58, 0.6, 0.62, 0.65]) {
      const theme = generateTheme({ ...DEFAULT_INPUTS, accent: { l, c: 0.15, h: 150 } });
      for (const mode of MODES) {
        const { accent, "accent-hover": hover, "on-accent": text } = theme[mode].semantic;
        expect(worstContrast(text, accent), `${mode} L ${l}`).toBeGreaterThanOrEqual(4.5);
        expect(worstContrast(text, hover), `${mode} L ${l} hover`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("the contrast guard", () => {
  it("clears every pair at the corners of the input space", () => {
    for (const contrast of [0, 100]) {
      for (const hue of [0, 120, 240]) {
        for (const end of [0, 1] as const) {
          const theme = generateTheme({
            base: { hue, chroma: 0.08 },
            accent: { l: 0.6, c: 0.15, h: 150 },
            contrast,
            page: { light: PAGE_RANGE.light[end], dark: PAGE_RANGE.dark[end] },
          });
          for (const mode of MODES) {
            const failed = checkContrast(theme[mode]).filter(({ pass }) => !pass);
            expect(failed, `${mode}, hue ${hue}, contrast ${contrast}, page ${end}`).toEqual([]);
          }
        }
      }
    }
  });

  it("leaves the tuned curve alone for the default inputs", () => {
    const theme = generateTheme();
    for (const mode of MODES) {
      for (const ramp of ["neutral", ...COLORED_STATES] as const) {
        // Neutrals are inside every gamut. The mapping can shift a state's step by up to 0.02.
        const tolerance = ramp === "neutral" ? 0.001 : 0.02;
        theme[mode].ramps[ramp].forEach(({ oklch: [l] }, i) => {
          const gap = Math.abs(l - (LIGHTNESS[mode][i] ?? 0));
          expect(gap, `${mode} ${ramp} step ${i + 1}`).toBeLessThan(tolerance);
        });
      }
    }
  });
});

describe("inputs", () => {
  it("rejects values outside their ranges", () => {
    const bad = [
      { ...DEFAULT_INPUTS, contrast: 101 },
      { ...DEFAULT_INPUTS, accent: { l: 1.2, c: 0.1, h: 0 } },
      { ...DEFAULT_INPUTS, base: { hue: Number.NaN, chroma: 0.01 } },
      { ...DEFAULT_INPUTS, base: { hue: 85, chroma: -0.01 } },
      // Too light or too dark to leave room for a plate and a well.
      { ...DEFAULT_INPUTS, page: { light: 0.98, dark: 0.28 } },
      { ...DEFAULT_INPUTS, page: { light: 0.89, dark: 0.15 } },
    ];
    for (const inputs of bad) expect(() => generateTheme(inputs)).toThrow(RangeError);
  });

  it("normalizes hues", () => {
    const theme = generateTheme({ ...DEFAULT_INPUTS, base: { hue: 445, chroma: 0.01 } });
    expect(theme.inputs.base.hue).toBe(85);
  });
});
