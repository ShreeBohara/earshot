import { describe, expect, it } from "vitest";
import { lexicalRank, lexicalTokens } from "../src/timeline";

describe("lexicalRank", () => {
  it("tokenizes by letters and digits after NFKC and lowercasing", () => {
    expect(lexicalTokens("Ｒｅｖｉｅｗ the Q3-budget, 2027!")).toEqual([
      "review",
      "the",
      "q3",
      "budget",
      "2027",
    ]);
  });

  it("ranks turns sharing a query word by BM25, drops the rest, and breaks ties by ID", () => {
    const turns = [
      { id: "c", text: "The renewal quote went out." },
      { id: "a", text: "Renewal renewal: the quote is approved." },
      { id: "b", text: "Nothing about it here." },
      { id: "d", text: "The renewal quote went out." },
    ];
    expect(lexicalRank(turns, "When was the RENEWAL approved?")).toEqual(["a", "c", "d"]);
    expect(lexicalRank(turns, "renewal renewal")).toEqual(["a", "c", "d"]);
    expect(lexicalRank(turns, "missing")).toEqual([]);
    expect(lexicalRank([], "renewal")).toEqual([]);
  });
});
