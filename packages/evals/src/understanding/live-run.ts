// The first real test (docs/live-run.md): one person reads one script aloud on their own keys, and
// this compares what Earshot made of it with the script. The report names only the script's own
// words and the providers' numbers: never what was heard, so nothing the reader said by the way,
// and no key, account, or audio, can end up in it.
import type { EventEnvelope } from "@earshot/core";
import { turnsFromEvents, usageFromEvents } from "../check";
import type { DebriefScript, ExpectedField } from "../schema";
import { resolveDatePhrase } from "../verify";
import { type ScoredProposal, scoreDebrief } from "./score";

/**
 * Coastal Power Systems: a stage, an amount, and a promise "by the end of the week", so its date is
 * right whenever it's read. The company sounds like no other, so its deal links by itself; Allen
 * Foster sounds like Alan Foster, so the promise should ask which of them it's for.
 */
export const LIVE_RUN_SCRIPT = "d018";

/** The script with its spoken dates ("by the end of the week") counted from another day. */
export function forDay(script: DebriefScript, callTime: string, timeZone: string): DebriefScript {
  return {
    ...script,
    callTime,
    timeZone,
    turns: script.turns.map((turn) => ({
      ...turn,
      expect: turn.expect.map((proposal) => {
        const fields = Object.fromEntries(
          Object.entries(proposal.fields as Record<string, ExpectedField | undefined>).map(
            ([name, field]) => {
              const spoken = field && /date$/i.test(name) ? field.quote : null;
              const date = spoken && resolveDatePhrase(spoken, callTime, timeZone)?.date;
              return [name, date ? { ...field, value: date } : field];
            },
          ),
        );
        return { ...proposal, fields } as typeof proposal;
      }),
    })),
  };
}

export interface LiveRun {
  /** The session's whole event log. */
  readonly events: readonly EventEnvelope[];
  /** The session's record ids as the demo CRM's. */
  readonly targetIds: ReadonlyMap<string, string>;
  readonly startedAt: string;
  readonly timeZone: string;
}

const KIND: Readonly<Record<string, string>> = {
  deal_update: "Deal update",
  contact: "Contact",
  task: "Task",
  note: "Note",
  commitment: "Commitment",
  meeting: "Meeting",
};

/** What the script expects, in its own words. */
function describe({ expected }: ScoredProposal): string {
  const fields = Object.entries(expected.fields as Record<string, ExpectedField | undefined>)
    .filter(([name]) => name !== "counterpart")
    .map(([, field]) => (field ? String(field.value) : ""));
  return `${KIND[expected.type] ?? expected.type}: ${fields.filter(Boolean).join(", ")}`;
}

function verdict({ result, recordRight, wrongFields }: ScoredProposal): string {
  if (result === "right") return "right";
  if (result === "asked") return "asked which record, and offered the right one";
  if (result === "missed") return "**missed**: no such suggestion";
  const wrong = [...(recordRight ? [] : ["the record"]), ...wrongFields];
  return `**wrong**: ${wrong.join(", ")}`;
}

const seconds = (ms: number | undefined) =>
  ms === undefined ? "–" : `${(ms / 1000).toFixed(2)} s`;
const usd = (amount: number) => `$${amount.toFixed(4)}`;
const count = (n: number) => n.toLocaleString("en-US");

/** The report, or why there isn't one yet. */
export function liveRunMarkdown(source: DebriefScript, run: LiveRun): string {
  const script = forDay(source, run.startedAt, run.timeZone);
  // A press with nothing said in it is no part of the reading.
  let turns = turnsFromEvents(run.events).filter((turn) => turn.transcript !== null);
  let parts = script.turns;
  const asWritten = turns.length === parts.length;
  const [firstTurn] = turns;
  const [firstPart] = parts;
  if (!firstTurn || !firstPart) throw new Error("Nothing was heard in this debrief.");
  if (!asWritten) {
    // Heard in more or fewer turns than the script has parts, as hands-free can: compare it as one.
    parts = [
      {
        ...firstPart,
        text: parts.map((part) => part.text).join(" "),
        expect: parts.flatMap((part) => part.expect),
      },
    ];
    turns = [
      {
        ...firstTurn,
        transcript: turns.map((turn) => turn.transcript).join(" "),
        proposals: turns.flatMap((turn) => turn.proposals),
      },
    ];
  }
  const { score, proposals } = scoreDebrief(parts, turns, { targetIds: run.targetIds });
  const usage = usageFromEvents(run.events);
  // The first call's size says how much of Groq's 8,000 tokens a minute each part takes.
  const firstCall = run.events
    .filter((event) => event.type === "usage.recorded")
    .map((event) => event.payload as { kind?: string; inputTokens?: number; outputTokens?: number })
    .find((payload) => payload.kind === "llm");
  const all = turnsFromEvents(run.events);
  const failed = all.filter(
    (turn) => turn.outcome !== "proposals" && turn.outcome !== "nothing_to_propose",
  );
  const started = run.events.find((event) => event.type === "session.started")?.payload as
    | { providers?: Record<string, { provider: string; model: string } | undefined> }
    | undefined;
  const provider = (role: string) => {
    const used = started?.providers?.[role];
    return used ? `${used.provider}/${used.model}` : "unknown";
  };
  const heard = Math.max(0, score.words - score.wordErrors);
  const witnessed = run.events.some(
    (event) =>
      event.type === "turn.witnessed" &&
      (event.payload as { outcome?: string }).outcome === "compared",
  );
  return [
    `# Live run: ${script.id}, ${new Date(run.startedAt).toLocaleDateString("en-CA", { timeZone: run.timeZone })}`,
    "",
    `Speech-to-text ${provider("speechToText")}, model ${provider("llm")}, second witness ${witnessed ? "on" : "off"}.`,
    "",
    `- **Words heard right:** ${heard} of ${score.words} (${((100 * heard) / score.words).toFixed(0)}%)`,
    `- **Suggestions:** ${score.right} right, ${score.asked} asked, ${score.wrong} wrong, ${score.missed} missed, of ${score.expected} expected`,
    `- **Wrong accounts:** ${score.wrongAccounts}`,
    `- **Cost:** ${usd(usage.sttUsd + usage.llmUsd)} (speech ${usd(usage.sttUsd)}, model ${usd(usage.llmUsd)})`,
    `- **Tokens:** ${count(usage.inputTokens)} in (${count(usage.cachedInputTokens)} cached), ${count(usage.outputTokens)} out, over ${usage.llmCalls} calls; the first took ${count(firstCall?.inputTokens ?? 0)} in, ${count(firstCall?.outputTokens ?? 0)} out`,
    ...(failed.length > 0
      ? [
          `- **Parts that failed:** ${failed.length} (${[...new Set(failed.map((turn) => turn.outcome))].join(", ")})`,
        ]
      : []),
    ...(asWritten
      ? []
      : [
          `- Heard in ${all.length} turns instead of ${script.turns.length}, so it was compared as one.`,
        ]),
    ...(usage.sttUsd === 0 || !run.events.some((event) => event.type === "recap.created")
      ? ["- The last costs aren't saved yet. Wait 20 seconds and run this again."]
      : []),
    "",
    "| The script expects | Earshot |",
    "|---|---|",
    ...proposals.map((proposal) => `| ${describe(proposal)} | ${verdict(proposal)} |`),
    "",
    "| Part | Done talking → words | Done talking → card |",
    "|---|---|---|",
    ...all.map(
      (turn, index) =>
        `| ${index + 1} | ${seconds(turn.latency?.speechEndToFinalMs)} | ${turn.latency ? seconds(turn.latency.totalMs) : "no card"} |`,
    ),
    "",
  ].join("\n");
}
