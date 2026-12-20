// The parser's CPU time (docs/adr/0060's CPU budget): `pnpm --filter @earshot/calendar bench`, or
// `bench largest` for one calendar. Workers measure CPU, not wall time, and a cron tick on the
// Free plan gets 10 ms of it, so this reports process CPU (user + system): for a sync's steps (cut
// the window and store the cut as JSON; then, from the stored cut, parse `CALENDAR_STEP_BYTES` of
// it at a time), and for parsing in one go as a save does. "Cold" is the first run in a fresh
// process, before V8 has compiled anything: what a new Worker isolate pays; "warm" is the median
// of twenty runs after it (for steps, each step's median, and the longest of those). Run one
// calendar per process for honest cold numbers: whichever runs first pays for compiling the parser.
//
// The hostile calendars (test/hostile.ts) are written to cost as much as the budgets allow. `bench
// hostile` runs them all in one process (cold numbers for the first only), round by round with the
// largest real calendar so both see the same load on the machine, and compares each with it.
import { readFileSync } from "node:fs";
import { lastWorkSpent } from "../src/limits";
import {
  CALENDAR_STEP_BYTES,
  cutCalendar,
  parseCalendar,
  parseCalendarStep,
  readCalendarCut,
} from "../src/parse";
import { sampleCalendar } from "../src/sample";
import { HOSTILE } from "../test/hostile";
import { largeCalendar } from "../test/large";

const now = new Date();

function cpuMs(run: () => void): number {
  const before = process.cpuUsage();
  run();
  const used = process.cpuUsage(before);
  return (used.user + used.system) / 1000;
}

const median = (runs: number[]) =>
  [...runs].sort((a, b) => a - b)[Math.floor(runs.length / 2)] ?? 0;
const ms = (value: number) => `${value.toFixed(1)} ms`;

interface Sync {
  readonly cut: number;
  readonly steps: number[];
  readonly work: number[];
  readonly window: number;
  readonly units: number;
  /** How the sync ended: "ok", or the code of the step that stopped it. */
  readonly outcome: string;
}

/**
 * A sync's steps, timed: the cut (stored as JSON), then each parse step (from the stored cut)
 * until one fails or none is left.
 */
function syncSteps(text: string): Sync {
  let stored = "";
  let units = 0;
  const cut = cpuMs(() => {
    const made = cutCalendar(text, { now });
    if (made === null) throw new Error("not a calendar");
    units = made.units.length;
    stored = JSON.stringify(made);
  });
  const steps: number[] = [];
  const work: number[] = [];
  let outcome = "ok";
  let spent = 0;
  for (let from: number | null = 0; from !== null; ) {
    let next: number | null = null;
    const start = from;
    steps.push(
      cpuMs(() => {
        const read = readCalendarCut(JSON.parse(stored));
        if (read === null) throw new Error("unreadable cut");
        const step = parseCalendarStep(read, { now, from: start, spent });
        if (step.ok) {
          next = step.next;
          spent = step.spent;
        } else {
          outcome = step.code;
        }
      }),
    );
    work.push(spent - (work.length > 0 ? work.reduce((sum, used) => sum + used, 0) : 0));
    from = next;
  }
  return { cut, steps, work, window: stored.length, units, outcome };
}

interface Measured {
  readonly cutWarm: number;
  readonly stepCold: number;
  readonly stepWarm: number;
  readonly syncWarm: number;
  readonly oneGoWarm: number;
}

/** Runs a calendar's sync and its parse in one go, once each: a round of `measure`'s. */
interface Round {
  readonly sync: Sync;
  readonly oneGo: number;
}

function round(text: string): Round {
  const sync = syncSteps(text);
  return { sync, oneGo: cpuMs(() => parseCalendar(text, { now })) };
}

function measure(
  name: string,
  text: string,
  strict: boolean,
  rounds?: readonly Round[],
  first?: Sync,
): Measured {
  // Cold first: nothing has run in this process yet (unless the caller ran it already).
  const cold = first ?? syncSteps(text);
  const warmRuns =
    rounds?.map((run) => run.sync) ?? Array.from({ length: 20 }, () => syncSteps(text));
  // Each step's median over the runs, so one run's pause for garbage collection doesn't count as
  // the step's cost; then the longest step.
  const stepWarm = Math.max(
    ...cold.steps.map((_, i) => median(warmRuns.map((run) => run.steps[i] ?? 0))),
  );
  const cutWarm = median(warmRuns.map((run) => run.cut));
  const syncWarm = median(
    warmRuns.map((run) => run.cut + run.steps.reduce((sum, step) => sum + step, 0)),
  );
  let outcome = "";
  const oneGo = () => {
    const result = parseCalendar(text, { now });
    if (!result.ok && strict) throw new Error(result.code);
    outcome = result.ok
      ? `${result.events.length} meetings kept${result.truncated ? ", some left out" : ""}`
      : `refused: ${result.code}`;
  };
  const oneGoFirst = cpuMs(oneGo);
  const oneGoWork = lastWorkSpent();
  const oneGoWarm = median(
    rounds?.map((run) => run.oneGo) ?? Array.from({ length: 20 }, () => cpuMs(oneGo)),
  );
  if (strict && cold.outcome !== "ok") throw new Error(cold.outcome);
  const stepCold = Math.max(...cold.steps);
  console.log(
    [
      `${name}: ${(text.length / 1024).toFixed(0)} KiB; window ${(cold.window / 1024).toFixed(0)} KiB in ${cold.units} units; ${outcome}`,
      `  sync, ${cold.steps.length} steps of ${CALENDAR_STEP_BYTES / 1024} KiB (${cold.outcome}): cut ${ms(cold.cut)} cold, ${ms(cutWarm)} warm; ` +
        `longest step ${ms(stepCold)} cold (first ${ms(cold.steps[0] ?? 0)}), ${ms(stepWarm)} warm; ` +
        `most work in a step ${Math.max(...cold.work)} units; whole sync ${ms(syncWarm)} warm`,
      `  in one go: ${ms(oneGoFirst)} after the steps, ${ms(oneGoWarm)} warm; ${oneGoWork} units of work`,
    ].join("\n"),
  );
  return { cutWarm, stepCold, stepWarm, syncWarm, oneGoWarm };
}

const fixture = readFileSync(new URL("../fixtures/sample-calendar.ics", import.meta.url), "utf8");
const calendars: Record<string, () => string> = {
  largest: () => largeCalendar(now),
  // A busy rep's calendar: a year or two of meetings, a dozen series, a full fortnight ahead.
  typical: () => largeCalendar(now, { maxBytes: 300 * 1024, series: 12, ahead: 40 }),
  sample: () => sampleCalendar(fixture, { now }),
};
const chosen = process.argv.slice(2);
if (chosen.length === 1 && chosen[0] === "hostile") {
  // The largest real calendar as the bar, and every hostile one, a round of each at a time.
  const texts: [string, string][] = [
    ["largest", largeCalendar(now)],
    ...Object.entries(HOSTILE).map(([name, make]): [string, string] => [
      `hostile ${name}`,
      make(now),
    ]),
  ];
  // The largest's first sync is the cold one; the others' come after it, warm.
  const firsts = new Map(texts.map(([name, text]) => [name, syncSteps(text)]));
  const rounds = new Map<string, Round[]>(texts.map(([name]) => [name, []]));
  for (let i = 0; i < 21; i++) {
    for (const [name, text] of texts) rounds.get(name)?.push(round(text));
  }
  const results = texts.map(([name, text]) =>
    measure(name, text, name === "largest", rounds.get(name), firsts.get(name)),
  );
  const [bar, ...hostile] = results;
  if (!bar) throw new Error("no largest calendar");
  const worst = (pick: (result: Measured) => number) => Math.max(...hostile.map(pick));
  const line = (label: string, pick: (result: Measured) => number) =>
    `  ${label}: worst hostile ${ms(worst(pick))}, largest ${ms(pick(bar))}${worst(pick) <= pick(bar) ? "" : " (over)"}`;
  console.log(
    [
      "warm:",
      line("cut", (result) => result.cutWarm),
      line("longest step", (result) => result.stepWarm),
      line("whole sync", (result) => result.syncWarm),
      line("one go", (result) => result.oneGoWarm),
    ].join("\n"),
  );
} else {
  for (const name of chosen.length > 0 ? chosen : Object.keys(calendars)) {
    const make = calendars[name];
    if (!make) {
      throw new Error(
        `No calendar named ${name}: ${[...Object.keys(calendars), "hostile"].join(", ")}`,
      );
    }
    measure(name, make(), true);
  }
}
