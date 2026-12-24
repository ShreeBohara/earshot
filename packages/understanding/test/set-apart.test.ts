import { describe, expect, it } from "vitest";
import { onlySetsApart } from "../src/set-apart";

describe("onlySetsApart", () => {
  it.each([
    "Quill Dental is a different company.",
    "Quill Dental in Denver is a different company, and they're not part of this pilot.",
    "Quill Dental is a separate account, so don't touch that one.",
    "Quill Dental isn't involved, so nothing for them.",
    "Quill Dental isn't involved, so nothing for Quill Dental.",
    "Quill Dental in Denver and Quill Labs are separate accounts. No changes there.",
    "Not Quill Dental. They're a separate customer.",
    "Not to be confused with Quill Dental, which is a different business entirely.",
    "Um, Quill Dental is a, you know, a totally separate company, just leave them alone.",
  ])("says nothing else: %s", (text) => {
    expect(onlySetsApart(text)).toBe(true);
  });

  it.each([
    "Quill Dental isn't involved, so nothing for our new buyer.",
    // Alone, this may be the news.
    "Quill Dental isn't part of the pilot.",
    "Quill Dental isn't involved anymore, so nothing for them.",
    "Quill Dental is a separate company now.",
    "Quill Dental is a different company since the merger.",
    "Quill Dental is a different company, and they want a quote.",
    "Quill Dental is a different customer from the one we signed.",
    "Their buyer is a different company.",
    "They're a different company.",
    "They want a separate account for Denver.",
    "Not Quill Dental.",
    "Nothing for them.",
    "Is Quill Dental a different company?",
    "",
  ])("may be news: %s", (text) => {
    expect(onlySetsApart(text)).toBe(false);
  });

  it("answers at once, however long the clause", () => {
    const started = performance.now();
    for (const words of ["in of ", "In of ", "Quill in ", "the at ", "    ", "you "]) {
      const run = words.repeat(5_000);
      for (const text of [`nothing for ${run}?!`, `nothing for ${run}`, `${run}is a different`]) {
        expect(onlySetsApart(text.replace("?", ""))).toBe(false);
      }
    }
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
