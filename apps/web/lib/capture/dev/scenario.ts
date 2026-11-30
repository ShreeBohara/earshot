// Development only (see ../fake.ts): asks the edge Worker for its e2e scenario: the demo
// session, or an eval debrief by id. Only `wrangler dev src/e2e.ts` answers it, so this doubles
// as the check that turns go to cassettes rather than to a real provider.
// app/(app)/capture/page.tsx imports it only under `next dev`.
import "server-only";
import { EntityRef } from "@earshot/core";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { readSessionConfig } from "../../voice/config";
import type { FakeScenario, FakeVoiceSetup } from "../fake";

/** apps/edge/src/e2e.ts's E2E_SCENARIO_PATH. */
const SCENARIO_PATH = "/v1/e2e/scenario";

function isScenario(value: unknown): value is FakeScenario {
  if (typeof value !== "object" || value === null) return false;
  const scenario = value as Partial<FakeScenario>;
  return (
    scenario.version === 1 &&
    typeof scenario.startedAt === "string" &&
    typeof scenario.timeZone === "string" &&
    EntityRef.array().safeParse(scenario.entities).success &&
    (scenario.focusEntityId === undefined ||
      scenario.focusEntityId === null ||
      (scenario.entities ?? []).some((entity) => entity.id === scenario.focusEntityId)) &&
    (scenario.llm?.provider === "anthropic" || scenario.llm?.provider === "groq") &&
    typeof scenario.llm.model === "string" &&
    Array.isArray(scenario.turns) &&
    scenario.turns.every((turn) => typeof turn?.text === "string" && turn.text.length > 0)
  );
}

/** Which scenario to ask for: an eval script's id (`d001`), and whose cassettes. */
export interface ScenarioChoice {
  readonly script?: string | undefined;
  readonly llm?: string | undefined;
}

export async function loadFakeVoiceSetup(choice: ScenarioChoice = {}): Promise<FakeVoiceSetup> {
  const { edgeOrigin } = readSessionConfig(getCloudflareContext().env, "development");
  const query = new URLSearchParams();
  if (choice.script && /^d\d{3}$/.test(choice.script)) query.set("script", choice.script);
  if (choice.llm === "anthropic" || choice.llm === "groq") query.set("llm", choice.llm);
  const search = query.size > 0 ? `?${query}` : "";
  const scenarioUrl = `${edgeOrigin.replace(/^ws/, "http")}${SCENARIO_PATH}${search}`;
  try {
    const response = await fetch(scenarioUrl, {
      cache: "no-store",
      signal: AbortSignal.timeout(3_000),
    });
    const body: unknown = response.ok ? await response.json() : null;
    if (!isScenario(body)) return { status: "unavailable", scenarioUrl };
    const cassetteUrl = new URL("/v1/e2e/cassette", scenarioUrl);
    cassetteUrl.searchParams.set("script", choice.script ?? "demo-session");
    cassetteUrl.searchParams.set("llm", body.llm.provider);
    const cassette = await fetch(cassetteUrl, {
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    if (!cassette.ok) return { status: "unavailable", scenarioUrl };
    return { status: "ready", scenario: { ...body, cassette: await cassette.json() } };
  } catch {
    return { status: "unavailable", scenarioUrl };
  }
}
