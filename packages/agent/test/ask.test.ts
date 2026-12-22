// How a structured answer is asked for and repaired (ADR-0066). The requests on the wire are in
// requests.test.ts, and the waits between them in browser.test.ts.
import { describe, expect, it, vi } from "vitest";
import { describeShape, repaired, strictSchema } from "../src/ask";
import { LLM_MODELS } from "../src/extractor";
import { createMemoryReader, SUBMIT_ANSWER_JSON_SCHEMA } from "../src/memory";
import { createRecapper, SUBMIT_RECAP_JSON_SCHEMA } from "../src/recap";
import { SUBMIT_PROPOSALS_JSON_SCHEMA, submitProposalsInput } from "../src/schema";
import { DEMO_UTTERANCES, groqAnswer, groqToolCall } from "../src/testing/scenarios";
import { descriptions } from "./helpers";

type Node = Record<string, unknown>;
const SCHEMAS = {
  submit_proposals: SUBMIT_PROPOSALS_JSON_SCHEMA,
  submit_recap: SUBMIT_RECAP_JSON_SCHEMA,
  submit_answer: SUBMIT_ANSWER_JSON_SCHEMA,
};

/** Every schema node, and not the maps of property names. */
function nodes(node: Node): Node[] {
  const inner = [
    ...Object.values((node.properties ?? {}) as Record<string, Node>),
    ...((node.anyOf ?? []) as Node[]),
    ...(node.items ? [node.items as Node] : []),
  ];
  return [node, ...inner.flatMap(nodes)];
}

describe.each(Object.entries(SCHEMAS))("%s, as Groq's strict mode takes it", (_, schema) => {
  const strict = strictSchema(schema);

  it("uses only keywords Groq's docs list", () => {
    const allowed = [
      "type",
      "properties",
      "required",
      "additionalProperties",
      "items",
      "enum",
      "anyOf",
    ];
    for (const node of nodes(strict)) {
      for (const key of Object.keys(node)) expect(allowed).toContain(key);
    }
  });

  it("requires every property and allows no other", () => {
    for (const node of nodes(strict).filter(({ type }) => type === "object")) {
      expect(node.additionalProperties).toBe(false);
      expect(node.required).toEqual(Object.keys(node.properties as Node));
    }
  });

  it("leaves its descriptions to the prompt, which says each one once", () => {
    const shape = describeShape(schema);
    for (const text of new Set(descriptions(schema))) {
      expect(shape.split(text)).toHaveLength(2);
    }
  });
});

const quoted = (value: string | number) => ({ value, quote: "some words" });
const deal = (fields: object, extra: object = {}) => ({
  proposals: [{ type: "deal_update", target: null, fields, ...extra }],
});
const fix = (input: unknown) => {
  const out = repaired(input, SUBMIT_PROPOSALS_JSON_SCHEMA);
  return { out, valid: submitProposalsInput.safeParse(out).success };
};

describe("repaired", () => {
  it("fills in null for the empty fields a real debrief's answer left out", () => {
    const { out, valid } = fix(deal({ stage: quoted("Closed won") }));
    expect(valid).toBe(true);
    expect(out).toEqual(deal({ stage: quoted("Closed won"), amount: null, closeDate: null }));
  });

  it("drops a field the type doesn't have", () => {
    const contact = {
      type: "contact",
      fields: { name: quoted("Ana Ruiz"), title: null, company: null, email: null, phone: null },
    };
    const target = { quote: "Ana Ruiz", kind: "contact", company: null };
    const { out, valid } = fix({ proposals: [{ ...contact, target }] });
    expect(valid).toBe(true);
    expect(out).toEqual({ proposals: [contact] });
  });

  it("asks again rather than lose a value put in the wrong place", () => {
    const fields = { stage: quoted("Closed won"), amount: null };
    expect(fix(deal(fields, { closeDate: quoted("2027-01-20") })).out).toBeUndefined();
    expect(fix(deal(fields, { amount: quoted(500) })).out).toBeUndefined();
    // Another proposal's empty field of that name isn't where the value belongs.
    const note = { type: "note", target: null, fields: { body: quoted("x") } };
    const extra = { ...note, amount: quoted(500) };
    expect(fix({ proposals: [extra, ...deal(fields).proposals] }).valid).toBe(true);
  });

  it.each([
    ["a missing quote", deal({ stage: { value: "Closed won" } })],
    ["a missing required field", { proposals: [{ type: "note", target: null, fields: {} }] }],
    ["a type there isn't", { proposals: [{ type: "reminder", fields: {} }] }],
    ["a value of the wrong type", deal({ amount: quoted("lots") })],
    ["a date in words", deal({ closeDate: quoted("Friday") })],
    ["no list", {}],
  ])("makes nothing up for %s", (_, input) => {
    expect(fix(input).valid).toBe(false);
  });
});

describe("the recap and the memory reader on Groq", () => {
  const signal = new AbortController().signal;
  const recap = { sentences: [{ kind: "headline", text: "Done", quotes: ["Done"] }], lens: null };
  const answer = { answer: null, citations: [] };
  const recapper = (fetch: typeof globalThis.fetch) =>
    createRecapper({ provider: "groq", fetch }).write({
      utterances: DEMO_UTTERANCES,
      proposals: [],
      lens: null,
      apiKey: "key",
      signal,
    });
  const reader = (fetch: typeof globalThis.fetch) =>
    createMemoryReader({ provider: "groq", fetch }).ask({
      prompt: {
        instructions: "Call submit_answer exactly once.",
        prompt: "Question: when?",
        turns: [],
      },
      apiKey: "key",
      signal,
    });

  it.each([
    ["submit_recap", recapper, recap],
    ["submit_answer", reader, answer],
  ] as const)("%s: a strict JSON answer, or the tool if Groq won't", async (name, ask, output) => {
    const tokens = { input: 40, output: 8 };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(groqAnswer(output, tokens).body))
      .mockResolvedValueOnce(Response.json({ error: { message: "no" } }, { status: 400 }))
      .mockResolvedValueOnce(Response.json(groqToolCall(output, tokens, "01", name).body));
    expect(await ask(fetch)).toMatchObject({ output, attempts: 1 });
    expect(await ask(fetch)).toMatchObject({ output, attempts: 2 });
    const bodies = fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies.map(({ model }) => model)).toEqual(Array(3).fill(LLM_MODELS.groq));
    expect(bodies.map((body) => body.response_format?.json_schema.strict)).toEqual([
      true,
      true,
      undefined,
    ]);
    expect(JSON.stringify(bodies[0].messages)).not.toContain(name);
    expect(bodies[2].tool_choice.function.name).toBe(name);
  });
});
