// How a structured answer is asked for and repaired (ADR-0066). The requests on the wire are in
// requests.test.ts, and the waits between them in browser.test.ts.
import { describe, expect, it, vi } from "vitest";
import { describeShape, repaired, strictSchema } from "../src/ask";
import { createProposalExtractor, LLM_MODELS } from "../src/extractor";
import { createMemoryReader, SUBMIT_ANSWER_JSON_SCHEMA } from "../src/memory";
import { createRecapper, SUBMIT_RECAP_JSON_SCHEMA } from "../src/recap";
import { SUBMIT_PROPOSALS_JSON_SCHEMA, submitProposalsInput } from "../src/schema";
import {
  anthropicToolUse,
  DEMO_CALL_TIME,
  DEMO_TIME_ZONE,
  DEMO_UTTERANCES,
  groqAnswer,
  groqToolCall,
} from "../src/testing/scenarios";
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

  it("shows a field that may be null as one or the other", () => {
    const answer = { type: "object", properties: { answer: { type: ["string", "null"] } } };
    expect(describeShape(answer)).toContain("answer: string | null,");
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

  // The seven turns of the first quick check whose answers Groq refused (2026-12-22), by the fields
  // it named. The answers weren't kept, so each is tried with every way to say nothing.
  const contact = (fields: object) => ({ proposals: [{ type: "contact", fields }] });
  const nair = { name: quoted("Priya Nair"), title: quoted("managing director") };
  const REFUSED: [string, (nothing: unknown) => object][] = [
    [
      "d009 turn 1 and d018 turn 2, an amount",
      (nothing) => deal({ stage: nothing, amount: quoted(22_000), closeDate: nothing }),
    ],
    [
      "d009 turn 2 and d016 turn 2, a close date",
      (nothing) => deal({ stage: nothing, amount: nothing, closeDate: quoted("2027-01-15") }),
    ],
    [
      "d010 turn 1, an amount",
      (nothing) => deal({ stage: nothing, amount: quoted(185_000), closeDate: nothing }),
    ],
    [
      "d010 turn 2, a stage and a close date",
      (nothing) =>
        deal({ stage: quoted("Contract sent"), amount: nothing, closeDate: quoted("2027-01-20") }),
    ],
    [
      "d021 turn 4, a contact's title",
      (nothing) => contact({ ...nair, company: nothing, email: nothing, phone: nothing }),
    ],
  ];
  const NOTHING = [
    { value: null, quote: null },
    { value: null, quote: "" },
    { value: null, quote: "some words" },
    { value: null },
    { value: "", quote: null },
    { quote: "some words" },
    {},
  ];

  it.each(REFUSED)("counts a field that says nothing as left out: %s", (_, answer) => {
    for (const nothing of NOTHING) {
      expect(fix(answer(nothing))).toEqual({ out: answer(null), valid: true });
    }
  });

  it("does the same for an amount that's an empty text, and a record with no name", () => {
    const fields = { stage: quoted("Closed won"), amount: null, closeDate: null };
    expect(fix(deal({ ...fields, amount: { value: "", quote: "" } })).out).toEqual(deal(fields));
    const target = { quote: null, kind: "deal", company: { quote: null } };
    expect(fix(deal(fields, { target })).out).toEqual(deal(fields));
  });

  it("leaves an empty text that quotes words for `understand` to flag", () => {
    const fields = { amount: quoted(500), closeDate: { value: "", quote: "after the holidays" } };
    const { out, valid } = fix(deal(fields));
    expect(valid).toBe(true);
    expect(out).toEqual(deal({ stage: null, ...fields }));
  });

  it("asks again when an empty field's words are all the card has, or it holds more", () => {
    const amount = { value: null, quote: "a bit under forty grand" };
    expect(fix(deal({ stage: null, amount, closeDate: null })).out).toBeUndefined();
    const stray = { value: null, quote: "", text: "Closed won" };
    expect(fix(deal({ stage: stray, amount: quoted(500), closeDate: null })).valid).toBe(false);
    const named = { quote: null, kind: "deal", company: { quote: "Acme" } };
    expect(fix(deal({ amount: quoted(500) }, { target: named })).valid).toBe(false);
  });

  it.each([
    ["a value with an empty quote field", deal({ stage: { value: "Closed won", quote: null } })],
    [
      "a note with nothing in it",
      {
        proposals: [{ type: "note", target: null, fields: { body: { value: null, quote: null } } }],
      },
    ],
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

/** Groq's 400 for an answer that doesn't fit the schema, which carries the answer. */
const refusedWith = (answer: unknown) =>
  Response.json(
    { error: { code: "json_validate_failed", failed_generation: JSON.stringify(answer) } },
    { status: 400 },
  );
const TOKENS = { input: 40, output: 8 };

describe("an answer whose only fault is an empty field", () => {
  const empty = { value: null, quote: "" };
  const answer = (nothing: unknown) =>
    deal({ stage: nothing, amount: quoted(81_500), closeDate: nothing });
  it.each([
    ["Groq refused", () => refusedWith(answer(empty))],
    ["Groq sent", () => Response.json(groqAnswer(answer(empty), TOKENS).body)],
  ])("becomes cards on the first request when %s it", async (_, response) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => response());
    const result = await createProposalExtractor({ provider: "groq", fetch }).extract({
      utterances: DEMO_UTTERANCES,
      openAccount: null,
      callTime: DEMO_CALL_TIME,
      timeZone: DEMO_TIME_ZONE,
      apiKey: "key",
      signal: new AbortController().signal,
    });
    expect(result).toMatchObject({ drafts: answer(null).proposals, attempts: 1 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

// Claude's tool for cards isn't strict (ADR-0025), so its answers can be as loose as Groq's.
describe("Claude's answer when it doesn't fit the schema", () => {
  const stage = quoted("Closed won");
  const right = deal({ stage, amount: quoted(81_500), closeDate: null });
  const contact = {
    type: "contact",
    fields: { name: quoted("Ana Ruiz"), title: null, company: null, email: null, phone: null },
  };
  const sent = (input: unknown, stop?: string) => {
    const { body } = anthropicToolUse(input, TOKENS);
    return Response.json(stop ? { ...(body as object), stop_reason: stop } : body);
  };
  const extract = async (...responses: Response[]) => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    for (const response of responses) fetch.mockResolvedValueOnce(response);
    const result = await createProposalExtractor({ provider: "anthropic", fetch }).extract({
      utterances: DEMO_UTTERANCES,
      openAccount: null,
      callTime: DEMO_CALL_TIME,
      timeZone: DEMO_TIME_ZONE,
      apiKey: "key",
      signal: new AbortController().signal,
    });
    return { result, asked: fetch.mock.calls.map(([, init]) => String(init?.body)) };
  };

  it.each([
    ["a missing field", deal({ stage, amount: quoted(81_500) }), right],
    ["an empty object", deal({ stage, amount: quoted(81_500), closeDate: {} }), right],
    [
      "a target of null on a contact",
      { proposals: [{ ...contact, target: null }] },
      { proposals: [contact] },
    ],
  ])("is put right on the first request: %s", async (_, given, output) => {
    const { result } = await extract(sent(given));
    expect(result).toMatchObject({ drafts: output.proposals, attempts: 1 });
    expect(result.rejections).toBeUndefined();
  });

  it.each([
    [
      "a number sent as text",
      deal({ stage, amount: quoted("81500"), closeDate: null }),
      { field: "amount.value", rule: "wrong_type" },
    ],
    ["the list sent as text", { proposals: "[]" }, { field: "proposals", rule: "wrong_type" }],
    ["no list", {}, { field: "proposals", rule: "missing" }],
  ])("is asked for once more, with the problem: %s", async (_, given, rejection) => {
    const { result, asked } = await extract(sent(given), sent(right));
    expect(result).toMatchObject({ drafts: right.proposals, attempts: 2 });
    expect(result.rejections).toEqual([{ attempt: 1, by: "earshot", ...rejection }]);
    expect(asked[1]).toContain("Your previous submit_proposals call was rejected");
  });

  it("is asked for once more when it was cut off, not taken with its last fields empty", async () => {
    const { result } = await extract(sent(deal({ stage }), "max_tokens"), sent(right));
    expect(result).toMatchObject({ drafts: right.proposals, attempts: 2 });
    expect(result.rejections).toEqual([
      { attempt: 1, by: "earshot", field: null, rule: "truncated" },
    ]);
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
    ["submit_recap", recapper, { ...recap, lens: { fields: null } }, recap],
    ["submit_answer", reader, { answer: "", citations: [] }, answer],
    ["submit_answer", reader, { citations: [] }, answer],
  ] as const)(
    "%s: reads one with an empty field, refused or not",
    async (_, ask, given, output) => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(refusedWith(given))
        .mockResolvedValueOnce(Response.json(groqAnswer(given, TOKENS).body));
      expect(await ask(fetch)).toMatchObject({ output, attempts: 1 });
      expect(await ask(fetch)).toMatchObject({ output, attempts: 1 });
    },
  );

  it("keeps an empty lens quote as not mentioned, and asks again about an answer lost beside its citations", () => {
    const lens = (quote: unknown) => ({ ...recap, lens: { fields: [{ field: "pain", quote }] } });
    expect(repaired(lens(""), SUBMIT_RECAP_JSON_SCHEMA)).toEqual(lens(null));
    const cited = { answer: "", citations: [{ turn: "T1", quote: "some words" }] };
    expect(repaired(cited, SUBMIT_ANSWER_JSON_SCHEMA)).toBeUndefined();
    expect(repaired({ citations: cited.citations }, SUBMIT_ANSWER_JSON_SCHEMA)).toBeUndefined();
    expect(repaired({ sentences: recap.sentences }, SUBMIT_RECAP_JSON_SCHEMA)).toEqual(recap);
  });

  it.each([
    ["submit_recap", recapper, recap],
    ["submit_answer", reader, answer],
  ] as const)("%s: a strict JSON answer, or the tool if Groq won't", async (name, ask, output) => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(groqAnswer(output, TOKENS).body))
      .mockResolvedValueOnce(Response.json({ error: { message: "no" } }, { status: 400 }))
      .mockResolvedValueOnce(Response.json(groqToolCall(output, TOKENS, "01", name).body));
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
