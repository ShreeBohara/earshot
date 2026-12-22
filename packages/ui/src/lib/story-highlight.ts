// The highlighted row of a menu or a list, measured as it's painted. Stories only: nothing in the
// app imports this.
import { expect, waitFor } from "storybook/test";

type Rgb = readonly [number, number, number];

/** A CSS colour as the sRGB it paints over `under`, whatever syntax the browser reports it in. */
function painted(color: string, under: Rgb = [255, 255, 255]): Rgb {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2D canvas to read a colour with");
  context.fillStyle = `rgb(${under.join(" ")})`;
  context.fillRect(0, 0, 1, 1);
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

function luminance(rgb: Rgb): number {
  const [r = 0, g = 0, b = 0] = rgb.map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG 2.1 contrast ratio, from 1 (the same colour) to 21. */
function contrast(a: Rgb, b: Rgb): number {
  const [light = 0, dark = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/**
 * Checks that `row` is the highlighted one and that it shows: a solid ring of at least 2px, 3:1 on
 * the popup and on the row's own fill (WCAG 1.4.11), and a fill that isn't the popup's colour.
 */
export async function expectVisibleHighlight(row: HTMLElement, popup: HTMLElement): Promise<void> {
  await waitFor(() => expect(row).toHaveAttribute("data-highlighted"));
  const style = getComputedStyle(row);
  const behind = painted(getComputedStyle(popup).backgroundColor);
  const fill = painted(style.backgroundColor, behind);
  await expect(fill).not.toEqual(behind);
  await expect(style.outlineStyle).toBe("solid");
  await expect(Number.parseFloat(style.outlineWidth)).toBeGreaterThanOrEqual(2);
  const ring = painted(style.outlineColor, behind);
  await expect(contrast(ring, behind)).toBeGreaterThanOrEqual(3);
  await expect(contrast(ring, fill)).toBeGreaterThanOrEqual(3);
}
