// The debriefs nobody tunes on (debriefs/fresh/README.md). These tests check the files and never quote
// them, and a failure names a script and a turn, so working on something else doesn't show their words.
import { readdirSync, readFileSync } from "node:fs";
import { DEMO_CALL_TIME, SCENARIO_API_KEY } from "@earshot/agent/testing";
import { contacts } from "@earshot/demo-crm";
import { describe, expect, it } from "vitest";
import { chosenScripts, smokeScriptsSha256 } from "../scripts/smoke-io";
import {
  DebriefScriptFile,
  demoCompanyOf,
  demoEntity,
  expectedFields,
  heardText,
  localDate,
  parseUsd,
  resolveDatePhrase,
} from "../src";
import { FRESH_DEBRIEFS } from "../src/fresh";
import { LIVE_SCRIPTS, parseLiveScripts, SCRIPT_SETS, TUNED_SCRIPTS } from "../src/live";
import {
  askModel,
  heardRight,
  perfectAnswers,
  QUICK_MODELS,
  quickCostUsd,
  quickMarkdown,
  quickReport,
} from "../src/quick";
import { EvalReport } from "../src/report";
import { createPacer, runSmoke } from "../src/smoke";
import { ALL_DEBRIEFS, groundTruthProblems } from "../src/understanding";
import { resolveTimePhrase } from "../src/verify";

const DIRECTORY = new URL("../debriefs/fresh/", import.meta.url);
const IDS = Array.from({ length: 16 }, (_, place) => `d${201 + place}`);
const PROPOSALS = FRESH_DEBRIEFS.flatMap((script) =>
  script.turns.flatMap((turn, index) =>
    turn.expect.map((proposal) => ({
      where: `${script.id} turn ${index + 1}`,
      script,
      turn,
      proposal,
    })),
  ),
);

describe("the fresh debriefs", () => {
  it("are d201 to d216, each valid as it sits on disk", () => {
    const files = readdirSync(DIRECTORY).filter((name) => name.endsWith(".json"));
    expect(files.sort()).toEqual(IDS.map((id) => `${id}.json`));
    expect(FRESH_DEBRIEFS.map((script) => script.id)).toEqual(IDS);
    for (const id of IDS) {
      const raw = JSON.parse(readFileSync(new URL(`${id}.json`, DIRECTORY), "utf8"));
      expect(DebriefScriptFile.safeParse(raw).success, id).toBe(true);
    }
  });

  it("are in two sets of eight, by place alone, and in nothing that needs a recorded answer", () => {
    const a = SCRIPT_SETS["fresh-a"];
    const b = SCRIPT_SETS["fresh-b"];
    expect(a).toEqual(IDS.filter((_, place) => place % 2 === 0));
    expect(b).toEqual(IDS.filter((_, place) => place % 2 === 1));
    expect(parseLiveScripts("fresh-a")).toEqual(a);
    expect(parseLiveScripts(" fresh-b ")).toEqual(b);
    const others = new Set([
      ...ALL_DEBRIEFS.map((script) => script.id),
      ...LIVE_SCRIPTS,
      ...SCRIPT_SETS.next,
      ...SCRIPT_SETS.holdout,
    ]);
    expect(IDS.filter((id) => others.has(id))).toEqual([]);
  });

  // When a set's check has run and something is changed because of it, add its ids to TUNED_SCRIPTS and
  // take them out of here.
  it("have not been tuned on", () => {
    expect(IDS.filter((id) => TUNED_SCRIPTS.includes(id))).toEqual([]);
  });

  it("can be played by the quick check, by name", () => {
    expect(chosenScripts(SCRIPT_SETS["fresh-a"].join(",")).map((script) => script.id)).toEqual(
      SCRIPT_SETS["fresh-a"],
    );
    expect(smokeScriptsSha256(IDS)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("each have their own call time, on a weekday in working hours", () => {
    const taken = [...ALL_DEBRIEFS, ...FRESH_DEBRIEFS].map((script) => Date.parse(script.callTime));
    expect(new Set([...taken, Date.parse(DEMO_CALL_TIME)]).size).toBe(taken.length + 1);
    for (const { id, callTime, timeZone } of FRESH_DEBRIEFS) {
      const weekday = new Date(`${localDate(callTime, timeZone)}T00:00:00Z`).getUTCDay();
      expect([1, 2, 3, 4, 5], id).toContain(weekday);
      const hour = Number(
        new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(
          new Date(callTime),
        ),
      );
      expect(hour >= 8 && hour < 20, id).toBe(true);
    }
  });

  it("quote their own words, and give the dates, times and amounts those words say", () => {
    const measured = /(?:dueDate|closeDate|date|time|amount)$/u;
    const others = FRESH_DEBRIEFS.flatMap((script) =>
      groundTruthProblems(script, { construction: false }),
    )
      .map((problem) => problem.split(": ")[0] ?? "")
      .filter((where) => !measured.test(where));
    expect(others).toEqual([]);
    // The evals' resolvers know the older scripts' phrasings, not all of English. One they can't read
    // proves nothing either way, so only a different reading is a mistake. Two readers checked the rest.
    for (const { where, script, turn, proposal } of PROPOSALS) {
      for (const [name, { value, quote }] of expectedFields(proposal)) {
        const at = `${where} ${name}`;
        expect(heardText(turn).includes(quote), at).toBe(true);
        const read =
          name === "amount"
            ? // Only with its unit said: "forty" for forty thousand takes the deal's own amount to read.
              /hundred|thousand|\$/iu.test(quote)
              ? parseUsd(quote)
              : value
            : name === "time"
              ? resolveTimePhrase(quote)
              : name === "date" || name === "dueDate" || name === "closeDate"
                ? resolveDatePhrase(quote, script.callTime, script.timeZone)?.date
                : value;
        expect(read ?? value, at).toBe(value);
      }
    }
  });

  it("name only made-up people and addresses", () => {
    for (const script of FRESH_DEBRIEFS) {
      const text = script.turns.map((turn) => heardText(turn)).join(" ");
      for (const [address] of text.matchAll(/\S+@\S+/gu))
        expect(/\.example[.,;?!]*$/u.test(address), script.id).toBe(true);
      for (const [number] of text.matchAll(/\d{3}-\d{4}/gu))
        expect(number.startsWith("555-01"), script.id).toBe(true);
    }
  });

  it("make a contact card only for something the CRM doesn't hold", () => {
    for (const { where, proposal } of PROPOSALS) {
      if (proposal.type !== "contact") continue;
      const id = proposal.target.id;
      const held = contacts.find((contact) => contact.id === id);
      if (!held || id === null) continue;
      expect(proposal.fields.name.value === demoEntity(id).name, where).toBe(true);
      const news = expectedFields(proposal).filter(
        ([name, { value }]) =>
          (name === "title" || name === "email" || name === "phone") &&
          held[name].toLowerCase() !== String(value).toLowerCase(),
      );
      expect(news.length, where).toBeGreaterThan(0);
      expect(demoCompanyOf(id), where).toBeDefined();
    }
  });

  it("play through the quick check with every labelled card made, and its report's warning", async () => {
    // No count of right cards here: a perfect model doesn't get them all, since Earshot's own code still
    // reads the dates, amounts and records. Which ones is for the final check to say.
    let at = 0;
    const sleep = async (ms: number) => {
      at += ms;
    };
    const [model] = QUICK_MODELS;
    const run = await runSmoke({
      provider: "groq",
      asked: { model, costUsd: (usage) => quickCostUsd(model, usage) },
      scripts: FRESH_DEBRIEFS.map(heardRight),
      recap: false,
      apiKey: SCENARIO_API_KEY,
      fetchFor: (script) => askModel(perfectAnswers(script), { model, effort: "low" }),
      budgetUsd: 1,
      perCallUsd: 0.001,
      promptCache: false,
      pacer: createPacer({ now: () => at, sleep, maxPerMinute: 60 }),
      sleep,
      random: () => 0.5,
    });
    const report = quickReport([run], {
      effort: "low",
      before: EvalReport.parse(
        JSON.parse(
          readFileSync(
            new URL("../baselines/live-2026-12-22.report.json", import.meta.url),
            "utf8",
          ),
        ),
      ),
      ownWords: new Set(IDS),
      createdAt: "2026-12-23T00:00:00.000Z",
      source: "test",
      rehearsal: true,
    });
    expect(report.complete).toBe(true);
    const missed = report.runs[0]?.results.filter(({ score }) => score.missed > 0);
    expect(missed?.map(({ script }) => script)).toEqual([]);
    const markdown = quickMarkdown(report, "Run B");
    expect(markdown).toContain(
      "**Some of these are `fresh-a` scripts, kept for the final check.**",
    );
    expect(markdown).toContain(
      "**Some of these are `fresh-b` scripts, kept for the final check.**",
    );
  });
});
