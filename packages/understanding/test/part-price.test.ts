import { describe, expect, it } from "vitest";
import { findAmounts } from "../src/normalize";
import { partOfPrice } from "../src/part-price";

/** Reads the first sum said, or the one `at` names. */
function read(text: string, { at, trialDeal }: { at?: string; trialDeal?: boolean } = {}) {
  const [sum] = findAmounts(text).filter(
    ({ bare, text: words }) => !bare && (at === undefined || words.includes(at)),
  );
  if (!sum) throw new Error(`no sum in "${text}"`);
  const { part, said } = partOfPrice(text, [sum.start, sum.end], { trialDeal: trialDeal ?? false });
  return { part, said: text.slice(...said) };
}

describe("partOfPrice", () => {
  it.each([
    "Phase one is forty thousand, then we talk about the other plants.",
    "It's forty thousand for the first phase.",
    "They signed off on forty thousand for the first year, with two more to follow.",
    "They'll pay a deposit of ten thousand this month.",
    "They're putting twelve thousand up front.",
    "The first installment is $15,000.",
    "They'd go with forty thousand to start.",
    "They want a pilot at eight thousand before the full rollout.",
    "It comes to two hundred dollars a seat.",
    "They agreed to nine hundred per month.",
    "They agreed to twenty thousand a year for three years.",
  ])("is a part: %s", (text) => {
    expect(read(text).part).toBe("part");
  });

  it.each([
    "Set the deal to forty thousand for the first phase.",
    "They'll pay forty thousand now, and the rest in March.",
    "They'll pay forty thousand now. The balance comes in March.",
    "They want to phase it, so forty thousand this spring.",
    "They'll pay half, forty thousand, up front.",
    "Bump the amount to forty thousand, and the remainder follows next year.",
  ])("may be a part: %s", (text) => {
    expect(read(text).part).toBe("unsure");
  });

  it.each([
    "They agreed to forty thousand for next year.",
    "They approved the starter plan at twenty-two thousand.",
    "They agreed to forty thousand a year.",
    "The first phase went well, so bump the deal to forty thousand.",
    "After the first phase they agreed to forty thousand.",
    "Now that it's over, forty thousand after the pilot.",
    "The total is forty thousand, with the first phase in January.",
    "It's forty thousand for the whole thing, deposit included.",
    "They signed at forty thousand, and the rest of the team is thrilled.",
    "They signed at forty thousand. The rest of the call was about training.",
    "In their first year with us they went from ten to forty thousand.",
    "It isn't phased anymore, it's forty thousand.",
    "They want to start in February, and forty thousand works for them.",
    "The close date is in the first quarter, at forty thousand.",
  ])("is the price: %s", (text) => {
    expect(read(text).part).toBeNull();
  });

  it("takes a pilot's price as the price of a deal that is a pilot", () => {
    const text = "The Maple Court pilot comes in at eight thousand.";
    expect(read(text).part).toBe("part");
    expect(read(text, { trialDeal: true }).part).toBeNull();
    // Its first phase is still only a part.
    const phased = "The first phase of the Maple Court pilot is eight thousand.";
    expect(read(phased, { trialDeal: true }).part).toBe("part");
  });

  it("gives the sentences that say so, and no others", () => {
    const text = "Good call today. They'll pay forty thousand now. The rest comes in March. Bye.";
    expect(read(text).said).toBe("They'll pay forty thousand now. The rest comes in March.");
    expect(read("Hi. Phase one is $1.5 million. Bye.").said).toBe("Phase one is $1.5 million.");
  });

  it("reads each sum by its own words", () => {
    const text = "The deal is ninety thousand, and the deposit is ten thousand.";
    expect(read(text, { at: "ten" }).part).toBe("part");
    expect(read(text, { at: "ninety" }).part).toBeNull();
  });
});
