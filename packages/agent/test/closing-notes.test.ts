// No note for words that only end the debrief, or only set a company apart (ADR-0076). Invented names only.
import type { UtteranceFinalV2 } from "@earshot/core";
import { buildLinkIndex } from "@earshot/understanding/link";
import { describe, expect, it, vi } from "vitest";
import { deviceModelCall } from "../src/browser";
import { withoutClosingNotes } from "../src/closing-notes";
import { LLM_MODELS } from "../src/extractor";
import { heldContacts } from "../src/held";
import type { ToolProposal } from "../src/schema";
import { anthropicToolUse } from "../src/testing/scenarios";

const index = buildLinkIndex([
  { id: "harbor", kind: "company", name: "Blue Harbor Analytics", aliases: ["Blue Harbor"] },
  { id: "tidewater", kind: "company", name: "Tidewater Biotech", aliases: ["Tidewater"] },
]);
const session = { index, focusEntityId: null, recent: [] };
const said = (text: string): UtteranceFinalV2 => ({
  utteranceId: "01a1c6e5-0000-7000-8000-000000000001",
  text,
  confidence: 0.95,
  startMs: 0,
  endMs: 4_000,
  witness: "biased",
});
const note = (value: string, quote = value): ToolProposal => ({
  type: "note",
  target: { quote: "Blue Harbor", kind: "company", company: null },
  fields: { body: { value, quote } },
});
const kept = (text: string, draft: ToolProposal) =>
  withoutClosingNotes([draft], { utterances: [said(text)], session }).length === 1;

describe("a note that only ends the debrief", () => {
  it.each([
    "That's all from Blue Harbor.",
    "That wraps up Blue Harbor.",
    "Okay, that's everything, thanks.",
    "That's it for Blue Harbor. Moving on to Tidewater.",
  ])("isn't made: %s", (text) => {
    expect(kept(text, note(text))).toBe(false);
  });

  it("isn't made in the model's own words either, when the turn says nothing else", () => {
    const quote = "That's all from Blue Harbor";
    expect(kept(`${quote}.`, note("The Blue Harbor debrief is over.", quote))).toBe(false);
  });

  it("goes alone: the turn's other cards stay", () => {
    const text = "They want a second site. That's all from Blue Harbor.";
    const news = note("They want a second site.");
    const drafts = [news, note("That's all from Blue Harbor.")];
    expect(withoutClosingNotes(drafts, { utterances: [said(text)], session })).toEqual([news]);
  });
});

describe("a note that only sets a company apart", () => {
  const apart = "Quill Dental in Denver is a different company, so nothing changes there.";

  it("isn't made, in the rep's words or the model's", () => {
    expect(kept(apart, note(apart))).toBe(false);
    expect(kept(apart, note("Quill Dental isn't part of the pilot.", "Quill Dental"))).toBe(false);
  });

  it("goes alone, and stays when it says more or the quoted sentence does", () => {
    const news = "They want a second site.";
    const text = `${news} ${apart}`;
    expect(kept(text, note(apart))).toBe(false);
    expect(kept(text, note(news))).toBe(true);
    expect(kept(text, note("They want a second site, not Quill Dental.", apart))).toBe(true);
    const lost = "Quill Dental is a different company, and they took the deal.";
    expect(kept(lost, note(lost))).toBe(true);
  });
});

describe("a note that stays", () => {
  it.each([
    "That's all they'll pay this year.",
    "That's it for the pilot, they're out.",
    "That wraps up their budget.",
    "That's all from Blue Harbor, they signed.",
    "That's all from Blue Harbor until March.",
  ])("says something: %s", (text) => {
    expect(kept(text, note(text))).toBe(true);
  });

  it("quotes only the start of a sentence that says more", () => {
    expect(kept("That's it for the pilot, they're out.", note("They're out.", "That's it"))).toBe(
      true,
    );
    expect(kept("That's all they'll pay this year.", note("That's all.", "That's all"))).toBe(true);
  });

  it("says something else the turn did, whatever it quotes", () => {
    const text = "They want a second site. That's all from Blue Harbor.";
    expect(kept(text, note("They want a second site.", "That's all from Blue Harbor."))).toBe(true);
    expect(kept(text, note(text))).toBe(true);
  });

  it("isn't a note, or quotes words nobody said", () => {
    const text = "That's all from Blue Harbor.";
    const task = {
      type: "task",
      target: null,
      fields: { title: { value: text, quote: text }, dueDate: null, dueTime: null },
    } as unknown as ToolProposal;
    expect(kept(text, task)).toBe(true);
    expect(kept(text, note(text, "That wraps up Tidewater."))).toBe(true);
  });
});

it("never leaves the device", async () => {
  const text = "That's all from Blue Harbor.";
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json(anthropicToolUse({ proposals: [note(text)] }, { input: 9, output: 9 }).body),
  );
  const result = await deviceModelCall({
    sessionId: "session",
    turnId: "turn",
    utterances: [said(text)],
    callTime: "2026-12-22T03:34:57.835Z",
    timeZone: "America/Los_Angeles",
    openAccount: null,
    llm: { provider: "anthropic", model: LLM_MODELS.anthropic },
    key: async () => "device-canary-for-this-call",
    signal: new AbortController().signal,
    fetch,
    known: { held: await heldContacts("one-session", []), session, earlier: [] },
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(result)).not.toContain("That's all from");
});
