// What somebody without an account can open on a built copy. The signed-in pages are in app/(app)/.
import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { developmentOnly } from "@/lib/development-only";

const APP = path.join(import.meta.dirname, "../app");

/** Hides both the page and its title (lib/development-only.ts). */
const hidden = (file: string) =>
  readFileSync(path.join(APP, file), "utf8").split("\n  developmentOnly();").length === 3;

it("is the landing page, the demo and sign-in, unless a new page is meant to be", () => {
  const open = globSync("**/page.tsx", { cwd: APP })
    .filter((file) => !file.startsWith("(app)/") && !hidden(file))
    .map((file) => `/${path.dirname(file).replace(/^\.$/, "")}`);
  expect(open.sort()).toEqual(["/", "/demo", "/sign-in"]);
});

it("isn't a page for whoever works on Earshot, which only next dev has", () => {
  vi.stubEnv("NODE_ENV", "development");
  expect(developmentOnly).not.toThrow();
  vi.stubEnv("NODE_ENV", "production");
  expect(developmentOnly).toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
  vi.unstubAllEnvs();
});
