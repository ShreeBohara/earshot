import { describe, expect, it } from "vitest";
import { findAmounts } from "../src/normalize";
import { partOfPrice } from "../src/part-price";

/** Reads the first sum said, or the one `at` names. */
function read(text: string, { at, deal }: { at?: string; deal?: string } = {}) {
  const [sum] = findAmounts(text).filter(
    ({ bare, text: words }) => !bare && (at === undefined || words.includes(at)),
  );
  if (!sum) throw new Error(`no sum in "${text}"`);
  const { part, said } = partOfPrice(text, [sum.start, sum.end], { dealNames: deal ? [deal] : [] });
  return { part, said: text.slice(...said) };
}

describe("partOfPrice", () => {
  it.each([
    "Phase one is forty thousand, then we talk about the other plants.",
    "It's forty thousand for the first phase.",
    "They signed off on forty thousand for the first year, with two more to follow.",
    "They'll pay a deposit of ten thousand this month.",
    "The first installment is $15,000.",
    "They'd go with forty thousand to start.",
    "They want a pilot at eight thousand before the full rollout.",
    "It comes to two hundred dollars a seat.",
    "They agreed to nine hundred per month.",
    "They agreed to twenty thousand a year for three years.",
    "They agreed to nine hundred for each location.",
    "It's nine hundred for every clinic.",
    "They're paying nine hundred monthly.",
    "It's nine hundred on a monthly basis.",
    "The first half is twenty thousand.",
    "Part one is twenty thousand.",
    "Stage one of the project is twenty thousand.",
    "The final payment is twenty thousand.",
  ])("is a part: %s", (text) => {
    expect(read(text).part).toBe("part");
  });

  it.each([
    "Set the deal to forty thousand for the first phase.",
    "They'll pay forty thousand now, and the rest in March.",
    "They'll pay forty thousand now. The balance comes in March.",
    "They want to phase it, so forty thousand this spring.",
    "They'll pay half, forty thousand, up front.",
    "They're putting twelve thousand up front.",
    "Half now, that's twenty thousand, and half on delivery.",
    "Twenty thousand now and thirty thousand on delivery.",
    "Twenty thousand of it is approved.",
    "They've signed off on twenty thousand out of the ninety.",
    "Twenty thousand is approved so far.",
    "Half of it, twenty thousand, is approved.",
    "They approved twenty thousand for part of the rollout.",
    "They'll start with twenty thousand.",
    "Add another twenty thousand to the deal.",
    "In the first phase they'll pay twenty thousand.",
    // Something here also speaks for the whole price.
    "They want to expand the pilot to six sites at forty thousand.",
    "The trial converts at forty thousand.",
    "The renewal for year three is forty thousand.",
    "Phase one of the contract is forty thousand.",
    "The pilot under the annual agreement is forty thousand.",
    "The entire first phase is forty thousand.",
    "They'll extend the pilot to six more sites for forty thousand on a full contract.",
    "Bump the amount to forty thousand, and the remainder follows next year.",
  ])("may be a part: %s", (text) => {
    expect(read(text).part).toBe("unsure");
  });

  it.each([
    "They agreed to forty thousand for next year.",
    "They approved the starter plan at twenty-two thousand.",
    "They agreed to forty thousand a year.",
    "They'll convert the trial to a paid plan at forty thousand.",
    "They want to move the pilot to production at forty thousand.",
    "They'd go from pilot to full rollout at forty thousand.",
    "They'll extend the pilot into a full contract for forty thousand.",
    "They upgraded from the trial to the annual plan for forty thousand.",
    "They're paying the full forty thousand up front.",
    "They'll prepay the forty thousand up front.",
    "They'll pay all of it up front, forty thousand.",
    "They'll pay forty thousand in one payment.",
    "It's forty thousand, payable in two installments.",
    "Half of the team loves it, and forty thousand works for them.",
    "They'll close in the first half at forty thousand.",
    "The first half of the year works for them at forty thousand.",
    "It was thirty thousand, and it's forty thousand now.",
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

  it.each([
    ["The Maple Court pilot comes in at eight thousand.", "Maple Court - Pilot program"],
    ["Phase two is approved at eight thousand.", "Maple Court - Phase 2"],
    ["The second phase is approved at eight thousand.", "Maple Court - Phase two"],
    ["Year two is eight thousand.", "Maple Court - Second year renewal"],
    ["The retainer is eight thousand.", "Maple Court - Retainer"],
  ])("is the price of a deal that is that part: %s", (text, deal) => {
    expect(read(text).part).toBe("part");
    expect(read(text, { deal }).part).toBeNull();
  });

  it("is still a part when the deal is another one", () => {
    const pilot = "The first phase of the Maple Court pilot is eight thousand.";
    expect(read(pilot, { deal: "Maple Court - Pilot program" }).part).toBe("part");
    const first = "Phase one is eight thousand.";
    expect(read(first, { deal: "Maple Court - Phase 2" }).part).toBe("part");
    const deposit = "The deposit for phase two is eight thousand.";
    expect(read(deposit, { deal: "Maple Court - Phase 2" }).part).toBe("part");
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

it("reads a very long turn at once", () => {
  const started = performance.now();
  for (const words of ["pilot to ", "first half of ", "after the ", "in the first ", "of it "]) {
    const run = words.repeat(4_000);
    partOfPrice(`${run}forty thousand ${run}`, [run.length, run.length + 14]);
  }
  expect(performance.now() - started).toBeLessThan(2_000);
});
