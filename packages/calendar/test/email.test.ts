import { describe, expect, it } from "vitest";
import { calendarAddress, companyDomain, domainName, withinDomain } from "../src/email";
import { isFreeMail } from "../src/freemail";
import { plainText } from "../src/text";

describe("calendarAddress", () => {
  it.each([
    ["mailto:Dana.Lee@Acme-Dynamics.example", "dana.lee@acme-dynamics.example"],
    ["MAILTO: ops+cal@eu.acme.example ", "ops+cal@eu.acme.example"],
    ["o'brien@acme.example", "o'brien@acme.example"],
    ["a@b.co", "a@b.co"],
    ["user@xn--bcher-kva.example", "user@xn--bcher-kva.example"],
  ])("reads %j", (value, expected) => {
    expect(calendarAddress(value)).toBe(expected);
  });

  it.each([
    [null],
    [""],
    ["mailto:"],
    ["urn:uuid:1234"],
    ["no-at-sign.example"],
    ["@acme.example"],
    ["dana@"],
    ["dana@localhost"],
    ["dana@127.0.0.1"],
    ["dana@-acme.example"],
    ["dana lee@acme.example"],
    ['"dana"@acme.example'],
    ["dana@acme..example"],
    [`${"a".repeat(65)}@acme.example`],
    [`dana@${"a".repeat(64)}.example`],
  ])("refuses %j", (value) => {
    expect(calendarAddress(value)).toBeNull();
  });

  it("reads a long address without backtracking", () => {
    const started = performance.now();
    expect(calendarAddress(`${"a".repeat(60)}@${"b.".repeat(5_000)}example`)).toBeNull();
    expect(performance.now() - started).toBeLessThan(100);
  });
});

describe("domains", () => {
  it.each([
    ["Acme.example", "acme.example"],
    ["https://www.acme.example/about", "acme.example"],
    ["http://shop.acme.example:8080", "shop.acme.example"],
    ["acme.example.", "acme.example"],
    ["  www.ACME.example  ", "acme.example"],
    ["mailto:sales@acme.example", "acme.example"],
    ["", null],
    ["acme", null],
    ["10.0.0.1", null],
    [42, null],
  ])("reads the company domain %j", (value, expected) => {
    expect(companyDomain(value)).toBe(expected);
  });

  it("knows a subdomain from a look-alike", () => {
    expect(withinDomain("acme.example", "acme.example")).toBe(true);
    expect(withinDomain("eu.acme.example", "acme.example")).toBe(true);
    expect(withinDomain("notacme.example", "acme.example")).toBe(false);
    expect(withinDomain("acme.example.evil", "acme.example")).toBe(false);
  });

  it("refuses names that aren't DNS names", () => {
    expect(domainName("under_score.example")).toBe("under_score.example");
    expect(domainName(`${"a".repeat(64)}.example`)).toBeNull();
    expect(domainName("1.2.3.4")).toBeNull();
    expect(domainName("acme.123")).toBeNull();
  });

  it("knows free-mail domains and their subdomains", () => {
    for (const domain of ["gmail.com", "googlemail.com", "hotmail.co.uk", "proton.me", "me.com"]) {
      expect(isFreeMail(domain)).toBe(true);
    }
    expect(isFreeMail("eu.outlook.com")).toBe(true);
    expect(isFreeMail("acme.example")).toBe(false);
    expect(isFreeMail("notgmail.com")).toBe(false);
  });
});

describe("plainText", () => {
  it("makes one line of plain text, capped without splitting a character", () => {
    expect(plainText(" Quarterly\r\n\treview\u0000 ", 100)).toBe("Quarterly review");
    expect(plainText("a😀b", 2)).toBe("a");
    expect(plainText("abcdef", 3)).toBe("abc");
    expect(plainText(42, 10)).toBe("");
  });
});
