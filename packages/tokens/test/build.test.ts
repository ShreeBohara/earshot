import { describe, expect, it } from "vitest";
import {
  buildCss,
  buildJson,
  isReference,
  MODES,
  SHADCN_NAMES,
  tokenFiles,
  typographyTokens,
} from "../src";
import { themeFor } from "./inputs";

const theme = themeFor("default");
const css = buildCss(tokenFiles(theme));

/** The body of the first rule with this exact selector line, wherever it's nested. */
function block(selector: string): string {
  const start = css.indexOf(`${selector} {\n`);
  if (start === -1) throw new Error(`no block for ${selector}`);
  return css.slice(start, css.indexOf("}", start));
}

describe("tokens.css", () => {
  it("puts light on :root, dark on [data-theme=dark], and defaults to dark with prefers-color-scheme", () => {
    expect(css).toContain(':root,\n[data-theme="light"] {\n  color-scheme: light;');
    expect(css).toContain('\n[data-theme="dark"] {\n  color-scheme: dark;');
    expect(css).toContain(
      '@media (prefers-color-scheme: dark) {\n  :root:not([data-theme="light"]) {\n    color-scheme: dark;',
    );
  });

  it("adds P3 overrides under @media (color-gamut: p3)", () => {
    expect(css).toMatch(
      /@media \(color-gamut: p3\) \{\n {2}:root,\n {2}\[data-theme="light"\] \{\n {4}--es-/,
    );
    expect(css).toContain("color(display-p3 ");
  });

  it("declares every shadcn alias in the light, dark, and prefers-color-scheme blocks", () => {
    const blocks = [
      '[data-theme="light"]',
      '[data-theme="dark"]',
      '  :root:not([data-theme="light"])',
    ];
    for (const selector of blocks) {
      for (const name of SHADCN_NAMES)
        expect(block(selector), selector).toMatch(`--${name}: var(--es-`);
    }
  });

  it("maps shadcn's --accent to the quiet fill and --primary to Earshot's accent", () => {
    for (const mode of MODES) {
      expect(theme[mode].shadcn.accent).toEqual({ semantic: "quiet" });
      expect(theme[mode].shadcn.primary).toEqual({ semantic: "accent" });
    }
    expect(css).toContain("  --accent: var(--es-quiet);");
    expect(css).toContain("  --primary: var(--es-accent);");
  });

  it("never paints one of shadcn's names in the cord's red", () => {
    for (const mode of MODES) {
      for (const name of SHADCN_NAMES) {
        const { semantic } = theme[mode].shadcn[name];
        expect(theme[mode].semantic[semantic].ramp, `${mode} --${name}`).not.toBe("cord");
      }
    }
  });

  it("caps durations under prefers-reduced-motion", () => {
    expect(css).toContain(
      "@media (prefers-reduced-motion: reduce) {\n  :root {\n    --es-duration-medium: var(--es-duration-reduced);",
    );
  });
});

describe("hand-written tokens", () => {
  it("sets everything in one family: headings bold, narrow, and tight, the rest at 450", () => {
    for (const [size, { $value }] of Object.entries(typographyTokens.type)) {
      if (isReference($value)) throw new Error(`type.${size} should be a composite, not an alias`);
      const heading = Number(size) >= 30;
      expect($value.fontFamily, size).toBe("{font.sans}");
      expect($value.fontWeight, size).toBe(
        heading ? "{font.weight.bold}" : "{font.weight.regular}",
      );
      if (heading) expect($value.letterSpacing, size).toBe(`{font.tracking.${size}}`);
    }
    expect(css).toContain('--es-font-sans: "Instrument Sans"');
    expect(css).toContain("--es-font-width-heading: 75;");
  });

  it("sizes text in rem, so it follows the size people set in their browser", () => {
    expect(css).toContain("--es-font-size-17: 1.0625rem;");
    expect(css).toContain("--es-font-line-height-17: 1.625rem;");
    expect(css).toContain("--es-font-tracking-48: -0.054rem;");
  });

  it("keeps tokens.json a single DTCG document with references that resolve", () => {
    const json = JSON.parse(buildJson(tokenFiles(theme))) as Record<string, unknown>;
    const references = JSON.stringify(json).match(/"\{[^"}]+\}"/g) ?? [];
    expect(references.length).toBeGreaterThan(50);
    for (const reference of references) {
      const path = reference.slice(2, -2).split(".");
      const target = path.reduce<unknown>(
        (node, key) => (node as Record<string, unknown> | undefined)?.[key],
        json,
      );
      expect(target, reference).toHaveProperty("$value");
    }
  });
});
