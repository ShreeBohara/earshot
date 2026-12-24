// The words that end a debrief (ADR-0062, ADR-0076). Invented names only.
import { describe, expect, it } from "vitest";
import { onlyCloses, saysDone } from "../src/closing";
import { buildLinkIndex } from "../src/link";

const INDEX = buildLinkIndex([
  { id: "harbor", kind: "company", name: "Blue Harbor Analytics", aliases: ["Blue Harbor"] },
  { id: "maple", kind: "company", name: "Fern & Maple", aliases: [] },
  { id: "beacon", kind: "company", name: "Beacon", aliases: [] },
  { id: "stone", kind: "company", name: "Quiet Stone Dental", aliases: [] },
  { id: "pilot", kind: "deal", name: "Beacon - Pilot", aliases: [], parentId: "beacon" },
  { id: "erin", kind: "contact", name: "Erin Vale", aliases: [], parentId: "harbor" },
]);

const DONE = [
  "That's everything.",
  "That’s everything",
  "that is everything",
  "Okay, that's it, thanks.",
  "So I think that's all for now.",
  "Alright, I'm done.",
  "All done!",
  "Nothing else, thank you.",
  "End the debrief.",
];
const DONE_WITH_ONE = [
  "That's all from Blue Harbor.",
  "That is all from Blue Harbor Analytics",
  "Okay, that's it for Beacon today, thanks.",
  "That's everything on Fern & Maple.",
  "That's all I have on Beacon.",
  "That wraps up Blue Harbor.",
  "That's all from Quiet Stone.",
];
const NEWS = [
  "That's all they'll pay this year.",
  "That's it for the pilot, they're out.",
  "That's it for the pilot.",
  "That's it for the Beacon pilot.",
  "That wraps up their budget.",
  "That wraps up Blue Harbor's budget.",
  "That's all from Blue Harbor until March.",
  "That's all Blue Harbor will spend.",
  "That's it for Erin Vale.",
  "That's it for Quiet.",
  "That's it for Stone Dental.",
  "That's it for Quiet Stone's renewal.",
  "That's not all from Blue Harbor.",
  "That's all for beacon lights.",
  "That's all for beacon.",
  "We're done with Blue Harbor.",
  "That's everything she needed from us.",
  "They said that's it for this quarter's budget.",
  "The deal is all done but the signature.",
  "I promised Allen Foster an onboarding plan by the end of the week.",
];

describe("saysDone", () => {
  it.each([
    ...DONE,
    "I promised them a plan by Friday. That's all I've got.",
    "Send the plan by Friday, and that's it.",
    "That's all from Beacon. And that's everything, thanks.",
  ])("%s", (text) => {
    expect(saysDone(text)).toBe("debrief");
    expect(saysDone(text, INDEX)).toBe("debrief");
  });

  it.each([...DONE_WITH_ONE, "They liked it. That's all from Beacon."])(
    "with the session's companies: %s",
    (text) => {
      expect(saysDone(text, INDEX)).toBe("company");
      expect(saysDone(text)).toBeNull();
    },
  );

  it.each([
    ...NEWS,
    "",
    "Thanks.",
    "Is that everything?",
    "That's all from Blue Harbor?",
    "That's all from Quillmark.",
    "Moving on to Beacon.",
    "That's everything. One more thing, move the close date.",
  ])("not: %s", (text) => {
    expect(saysDone(text, INDEX)).toBeNull();
  });
});

describe("onlyCloses", () => {
  it.each([
    ...DONE,
    ...DONE_WITH_ONE,
    "Moving on to Beacon.",
    "Okay, let's move on.",
    "Next up is Fern & Maple.",
    "That's it for Blue Harbor. Now on to Beacon.",
  ])("%s", (text) => {
    expect(onlyCloses(text, INDEX)).toBe(true);
  });

  it.each([
    ...NEWS,
    "",
    "Thanks.",
    "Send the plan by Friday, and that's it.",
    "That's all from Blue Harbor, they signed.",
    "That's all from Blue Harbor?",
    "Moving on from Blue Harbor.",
    "They're moving on to Beacon.",
    "Moving on to Quillmark.",
    "Moving on to Beacon in March.",
  ])("not: %s", (text) => {
    expect(onlyCloses(text, INDEX)).toBe(false);
  });
});
