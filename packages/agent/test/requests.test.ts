// What each adapter puts on the wire, read from the full request (cassettes keep only an excerpt).
import type { LlmProvider } from "@earshot/core";
import { describe, expect, it } from "vitest";
import { strictSchema } from "../src/ask";
import { createProposalExtractor } from "../src/extractor";
import { SUBMIT_PROPOSALS_JSON_SCHEMA } from "../src/schema";
import { cassette, SCENARIO_API_KEY, scenario } from "../src/testing";
import { runTurn } from "../src/turn";
import { descriptions, replay } from "./helpers";

interface Seen {
  readonly url: string;
  readonly headers: Headers;
  readonly body: Record<string, unknown>;
}

/** A fetch that records full requests and answers with the scenario's first response. */
function capturing(provider: LlmProvider) {
  const seen: Seen[] = [];
  const fixture = scenario(provider, "demo-turn-4");
  const fetch = async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    const request = new Request(input, init);
    seen.push({
      url: request.url,
      headers: request.headers,
      body: JSON.parse(await request.text()),
    });
    const response = fixture.responses[0];
    if (!response) throw new Error("no response");
    return new Response(JSON.stringify(response.body), { status: 200, headers: response.headers });
  };
  return { seen, fetch: fetch as typeof globalThis.fetch, turn: fixture.turn };
}

describe("the Anthropic request", () => {
  it("forces one strict submit_proposals call on claude-haiku-5-5, with no sampling settings", async () => {
    const { seen, fetch, turn } = capturing("anthropic");
    await createProposalExtractor({ provider: "anthropic", fetch }).extract({
      ...turn,
      apiKey: SCENARIO_API_KEY,
      signal: new AbortController().signal,
    });
    const [request] = seen;
    expect(request?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(request?.headers.get("x-api-key")).toBe(SCENARIO_API_KEY);
    expect(request?.headers.get("anthropic-version")).toBe("2023-06-01");
    const body = request?.body ?? {};
    expect(body.model).toBe("claude-haiku-5-5");
    expect(body.tool_choice).toEqual({
      type: "tool",
      name: "submit_proposals",
      disable_parallel_tool_use: true,
    });
    const tools = body.tools as { name: string; strict?: boolean }[];
    expect(tools.map((tool) => [tool.name, tool.strict])).toEqual([["submit_proposals", true]]);
    // Haiku 5.5 refuses non-default sampling, and skips thinking on a forced tool call.
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("thinking");
    // No cache markers unless asked: the committed cassettes key on these exact bytes.
    expect(JSON.stringify(body)).not.toContain("cache_control");
  });
});

describe("the prompt cache (promptCache, the live smoke eval's)", () => {
  async function bodies(provider: LlmProvider, promptCache: boolean) {
    const { seen, fetch, turn } = capturing(provider);
    await createProposalExtractor({ provider, fetch, promptCache }).extract({
      ...turn,
      apiKey: SCENARIO_API_KEY,
      signal: new AbortController().signal,
    });
    return seen[0]?.body ?? {};
  }

  /** A request body with every `cache_control` taken out. */
  function unmarked(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(unmarked);
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== "cache_control")
        .map(([key, item]) => [key, unmarked(item)]),
    );
  }

  it("marks the tool definition and the system prompt as 5-minute breakpoints, and nothing else", async () => {
    const body = await bodies("anthropic", true);
    const tools = body.tools as { name: string; cache_control?: unknown }[];
    expect(tools.map((tool) => [tool.name, tool.cache_control])).toEqual([
      ["submit_proposals", { type: "ephemeral" }],
    ]);
    const system = body.system as { type: string; text: string; cache_control?: unknown }[];
    expect(system).toHaveLength(1);
    expect(system[0]?.cache_control).toEqual({ type: "ephemeral" });
    expect(system[0]?.text).toContain("Call time: Tuesday, 2026-11-10 11:15");
    expect(JSON.stringify(body.messages)).not.toContain("cache_control");
  });

  it("changes no word the model sees: without the markers, the request is the uncached one", async () => {
    const plain = await bodies("anthropic", false);
    const cached = await bodies("anthropic", true);
    expect(unmarked(cached)).toEqual(unmarked(plain));
  });

  it("leaves a Groq request as it was", async () => {
    expect(await bodies("groq", true)).toEqual(await bodies("groq", false));
  });
});

describe("prompt v2 on the wire", () => {
  it("sends the open account, never the CRM list, through runTurn", async () => {
    const { seen, fetch, turn } = capturing("anthropic");
    await runTurn({
      extractor: createProposalExtractor({ provider: "anthropic", fetch }),
      ...turn,
      apiKey: SCENARIO_API_KEY,
      signal: new AbortController().signal,
    });
    const system = JSON.stringify(seen[0]?.body.system);
    expect(system).toContain("Open account: Acme Corp");
    for (const name of ["Akme Dynamics", "Acmi Dynamics", "Donna Lee", "Dana Li"]) {
      expect(system).not.toContain(name);
    }
  });
});

describe("the Groq request", () => {
  it("asks gpt-oss-120b for strict structured output at the lowest reasoning effort, with no tool", async () => {
    const { seen, fetch, turn } = capturing("groq");
    await createProposalExtractor({ provider: "groq", fetch }).extract({
      ...turn,
      apiKey: SCENARIO_API_KEY,
      signal: new AbortController().signal,
    });
    const [request] = seen;
    expect(request?.url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(request?.headers.get("authorization")).toBe(`Bearer ${SCENARIO_API_KEY}`);
    const body = request?.body ?? {};
    expect(body.model).toBe("openai/gpt-oss-120b");
    expect(body.reasoning_effort).toBe("low");
    expect(body.response_format).toEqual({
      type: "json_schema",
      json_schema: {
        name: "submit_proposals",
        strict: true,
        schema: strictSchema(SUBMIT_PROPOSALS_JSON_SCHEMA),
      },
    });
    expect(body).not.toHaveProperty("tools");
    expect(body).not.toHaveProperty("tool_choice");
    expect(body).not.toHaveProperty("temperature");
    // With no tool to call, a prompt that names one makes the model try, and Groq refuses that.
    expect(JSON.stringify(body.messages)).not.toContain("submit_proposals");
    // The schema's descriptions reach the model in the prompt.
    for (const description of descriptions(SUBMIT_PROPOSALS_JSON_SCHEMA)) {
      expect(JSON.stringify(body.messages)).toContain(JSON.stringify(description).slice(1, -1));
    }
  });

  it("forces the submit_proposals call instead when Groq refuses the strict request", async () => {
    const { result, fetch } = await replay("groq", "strict-refused-then-tool");
    expect(result.outcome).toBe("proposals");
    expect(result.completed).toMatchObject({ attempts: 2 });
    expect(result.completed).not.toHaveProperty("rejections");
    expect(fetch.played).toBe(2);
    const excerpts = cassette("groq", "strict-refused-then-tool").interactions.map(
      (interaction) => interaction.request.excerpt as { tool_choice?: unknown },
    );
    expect(excerpts.map((excerpt) => excerpt.tool_choice)).toEqual([
      undefined,
      { type: "function", function: { name: "submit_proposals" } },
    ]);
  });
});

describe.each(["anthropic", "groq"] as const)("%s: keys", (provider) => {
  it("builds the provider per call, so each call carries only its own key", async () => {
    const { seen, fetch, turn } = capturing(provider);
    const extractor = createProposalExtractor({ provider, fetch });
    const keys = ["first-user-key-0000000000000000000", "second-user-key-111111111111111111"];
    for (const apiKey of keys) {
      await extractor.extract({ ...turn, apiKey, signal: new AbortController().signal });
    }
    const sent = seen.map((request) =>
      provider === "anthropic"
        ? request.headers.get("x-api-key")
        : request.headers.get("authorization")?.replace(/^Bearer /, ""),
    );
    expect(sent).toEqual(keys);
    expect(JSON.stringify(extractor)).not.toContain("user-key");
  });

  it("refuses an empty key without calling the provider", async () => {
    const { seen, fetch, turn } = capturing(provider);
    const extract = createProposalExtractor({ provider, fetch }).extract({
      ...turn,
      apiKey: "  ",
      signal: new AbortController().signal,
    });
    await expect(extract).rejects.toMatchObject({ code: "key_rejected", attempts: 0 });
    expect(seen).toEqual([]);
  });

  it("only runs the provider's supported model", () => {
    expect(() => createProposalExtractor({ provider, model: "some-other-model" })).toThrow(
      RangeError,
    );
  });
});
