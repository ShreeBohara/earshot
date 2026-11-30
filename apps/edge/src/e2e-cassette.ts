import { CASSETTES, type Cassette } from "@earshot/agent/testing";
import type { LlmProvider } from "@earshot/core";
import { debriefAt } from "@earshot/evals";
import { evalCassette } from "@earshot/evals/cassettes";
/** The demo session's turns, every provider's: each request has its own recorded answer. */
export function demoCassette(provider: LlmProvider): Cassette {
  const file = CASSETTES[provider];
  const turns = Object.values(file.cassettes).filter((c) => c.name.startsWith("demo-turn-"));
  return {
    name: `${provider}-demo-session`,
    description: "Every turn of the demo session",
    interactions: turns.flatMap((turn) => turn.interactions),
  };
}

/** The cassette for a turn in a session that started at `callTime`: its eval script's, or the demo's. */
export function turnCassette(provider: LlmProvider, callTime: string): Cassette {
  const script = debriefAt(callTime);
  return script ? evalCassette(provider, script.id) : demoCassette(provider);
}
