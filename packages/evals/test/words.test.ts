import { describe, expect, it } from "vitest";
import { DEBRIEFS, turnTranscript, wordErrors } from "../src";

describe("wordErrors", () => {
  it("counts changed, dropped and added words", () => {
    expect(wordErrors("Call Aisha Khan tomorrow.", "call aisha khan tomorrow")).toEqual({
      said: 4,
      errors: 0,
    });
    expect(wordErrors("Call Aisha Khan tomorrow.", "Call Asia Khan").errors).toBe(2);
    expect(wordErrors("Call Aisha", "Please call Aisha").errors).toBe(1);
    expect(wordErrors("Call Aisha", "")).toEqual({ said: 2, errors: 2 });
    expect(wordErrors("", "hello")).toEqual({ said: 0, errors: 1 });
  });

  it("reads a number the same however it's written", () => {
    const said = "The final amount was eighty-one thousand five hundred dollars.";
    for (const heard of [
      "The final amount was $81,500.",
      "The final amount was 81500 dollars",
      "the final amount was eighty one thousand five hundred",
    ]) {
      expect(wordErrors(said, heard).errors, heard).toBe(0);
    }
    expect(wordErrors(said, "The final amount was $81,000.").errors).toBe(1);
    expect(wordErrors("the add-on's price", "the add ons price").errors).toBe(0);
  });

  it("hears every script's own words without an error", () => {
    for (const turn of DEBRIEFS.flatMap((script) => script.turns)) {
      const text = turnTranscript(turn);
      expect(wordErrors(text, text).errors, text).toBe(0);
    }
  });
});
