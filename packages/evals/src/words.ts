// How many of a script's words speech-to-text heard (word error rate), for runs on real providers.
// Formatting isn't an error: "$42,000", "42 thousand" and "forty-two thousand dollars" are the same
// words here, and so are "add-on" and "add on".
import { parseUsd } from "./verify";

const NUMBER_WORD =
  /^(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)$/;

/** The words of a text, lowercase and without punctuation, each spoken number as one figure. */
export function spokenWords(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .replace(/(\d),(?=\d{3})/g, "$1")
    .replace(/[’']/g, "")
    .split(/[^\p{L}\p{N}.]+/u)
    .map((token) => (/^\d+\.\d+$/.test(token) ? token : token.replaceAll(".", "")))
    .filter((token) => token !== "" && token !== "dollars");
  const words: string[] = [];
  let number: string[] = [];
  const endNumber = () => {
    if (number.length === 0) return;
    const value = parseUsd(number.join(" "));
    words.push(...(value === null ? number : [String(value)]));
    number = [];
  };
  for (const token of tokens) {
    if (NUMBER_WORD.test(token)) {
      number.push(token);
      continue;
    }
    endNumber();
    words.push(token);
  }
  endNumber();
  return words;
}

export interface WordCount {
  /** Words in the script. */
  readonly said: number;
  /** Words changed, dropped, or added: the word-level edit distance. */
  readonly errors: number;
}

export function wordErrors(script: string, heard: string): WordCount {
  const said = spokenWords(script);
  const got = spokenWords(heard);
  let row = got.map((_, index) => index + 1);
  said.forEach((word, i) => {
    let left = i + 1;
    let diagonal = i;
    row = got.map((candidate, j) => {
      const above = row[j] as number;
      left = Math.min(above + 1, left + 1, diagonal + (candidate === word ? 0 : 1));
      diagonal = above;
      return left;
    });
  });
  return { said: said.length, errors: row.at(-1) ?? said.length };
}
