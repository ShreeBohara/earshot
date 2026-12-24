import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import AppErrorPage from "@/app/(app)/error";
import ErrorPage from "@/app/error";
import GlobalError from "@/app/global-error";
import NotFound from "@/app/not-found";
import { errorCode } from "@/lib/error-code";

// next/font only exists while Next.js builds.
vi.mock("@/app/fonts", () => ({ fontClasses: "fonts" }));

const DETAIL = "select from session where token = 'made-up' at /srv/earshot/lib/db.ts";
const broken = (digest?: unknown) => Object.assign(new Error(DETAIL), { digest });

const html = (page: ReactElement) => renderToStaticMarkup(page);
const links = (markup: string) => [...markup.matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => m[1]);

describe("an error's number", () => {
  it("is the digest that Next.js also writes in the server's log", () => {
    expect(errorCode(broken("1210434311"))).toBe("1210434311");
  });

  it("is never anything else that came with the error", () => {
    for (const digest of [
      undefined,
      null,
      1210434311,
      "",
      "NEXT_REDIRECT;push;/x",
      "12 34",
      DETAIL,
    ])
      expect(errorCode(broken(digest)), String(digest)).toBeNull();
    for (const thrown of [undefined, null, "1210434311", { digest: "1210434311" }])
      expect(errorCode(thrown)).toBeNull();
  });
});

describe("the error pages", () => {
  const retry = () => {};
  const pages: [string, (error: unknown) => ReactElement][] = [
    ["a signed-in page", (error) => createElement(AppErrorPage, { error, retry })],
    ["any other page", (error) => createElement(ErrorPage, { error })],
    ["the root layout", (error) => createElement(GlobalError, { error })],
  ];

  it.each(pages)("say nothing about what broke but its number: %s", (_, page) => {
    const withNumber = html(page(broken("1210434311")));
    expect(withNumber).toContain("Something went wrong");
    expect(withNumber).toContain("1210434311");
    const without = html(page(broken()));
    expect(without).toContain("Something went wrong");
    expect(without).not.toContain("code");
    for (const markup of [withNumber, without, html(page(DETAIL)), html(page(undefined))]) {
      expect(markup).toContain("Something went wrong");
      expect(markup).not.toMatch(/made-up|select from|\.ts\b|Error:/);
    }
  });

  // Next.js builds the last of these ahead of time, and the policy runs no script on that copy.
  it.each([
    ["any other page", html(createElement(ErrorPage, { error: broken() }))],
    ["the root layout", html(createElement(GlobalError, { error: broken() }))],
    ["no page at all", html(createElement(NotFound))],
  ])("work without a script outside the signed-in pages: %s", (_, markup) => {
    expect(markup).not.toMatch(/<button|<script|onclick/i);
    expect(links(markup).at(-1)).toBe("/");
    expect(markup).toContain('<main id="main"');
  });

  it("offer another try at the same address", () => {
    expect(links(html(createElement(ErrorPage, { error: broken() })))).toEqual(["/", "", "/"]);
  });

  it("bring a whole document when the root layout is what broke", () => {
    const markup = html(createElement(GlobalError, { error: broken() }));
    expect(markup).toMatch(/^<html lang="en" class="fonts">/);
    expect(markup).toContain("<title>Something went wrong · Earshot</title>");
  });
});
