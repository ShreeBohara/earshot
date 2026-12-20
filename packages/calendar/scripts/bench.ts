// The parser's CPU time (docs/adr/0060's CPU budget): `pnpm --filter @earshot/calendar bench`, or
// `bench largest` for one calendar. Workers measure CPU, not wall time, and a cron tick on the
// Free plan gets 10 ms of it, so this reports process CPU (user + system): for a sync's steps (cut
// the window, then parse it `CALENDAR_STEP_BYTES` at a time), and for parsing in one go as a save
// does. "Cold" is the first run in a fresh process, before V8 has compiled anything: what a new
// Worker isolate pays; "warm" is the median of twenty runs after it. Run one calendar per process
// for honest cold numbers: whichever runs first pays for compiling the parser.
import { readFileSync } from "node:fs";
import {
  CALENDAR_STEP_BYTES,
  calendarWindowText,
  parseCalendar,
  parseCalendarStep,
} from "../src/parse";
import { sampleCalendar } from "../src/sample";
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

/** A sync's steps, timed: the cut, then each parse step. */
function syncSteps(text: string): { cut: number; steps: number[]; window: number; units: number } {
  let window = calendarWindowText(text, { now });
  const cut = cpuMs(() => {
    window = calendarWindowText(text, { now });
  });
  if (window === null) throw new Error("not a calendar");
  const windowText = window.text;
  const steps: number[] = [];
  for (let from: number | null = 0; from !== null; ) {
    let next: number | null = null;
    const start = from;
    steps.push(
      cpuMs(() => {
        const step = parseCalendarStep(windowText, { now, from: start });
        if (!step.ok) throw new Error(step.code);
        next = step.next;
      }),
    );
    from = next;
  }
  return { cut, steps, window: windowText.length, units: window.units };
}

function measure(name: string, text: string): void {
  // Cold first: nothing has run in this process yet.
  const cold = syncSteps(text);
  const warmRuns = Array.from({ length: 20 }, () => syncSteps(text));
  const longestWarm = median(warmRuns.map((run) => Math.max(...run.steps)));
  const cutWarm = median(warmRuns.map((run) => run.cut));
  let kept = 0;
  const oneGo = () => {
    const result = parseCalendar(text, { now });
    if (!result.ok) throw new Error(result.code);
    kept = result.events.length;
  };
  const oneGoFirst = cpuMs(oneGo);
  const oneGoWarm = median(Array.from({ length: 20 }, () => cpuMs(oneGo)));
  console.log(
    [
      `${name}: ${(text.length / 1024).toFixed(0)} KiB; window ${(cold.window / 1024).toFixed(0)} KiB in ${cold.units} units; ${kept} meetings kept`,
      `  sync, in ${cold.steps.length} steps of ${CALENDAR_STEP_BYTES / 1024} KiB: cut ${ms(cold.cut)} cold, ${ms(cutWarm)} warm; ` +
        `longest step ${ms(Math.max(...cold.steps))} cold (first ${ms(cold.steps[0] ?? 0)}), ${ms(longestWarm)} warm`,
      `  in one go: ${ms(oneGoFirst)} after the steps, ${ms(oneGoWarm)} warm`,
    ].join("\n"),
  );
}

const fixture = readFileSync(new URL("../fixtures/sample-calendar.ics", import.meta.url), "utf8");
const calendars: Record<string, () => string> = {
  largest: () => largeCalendar(now),
  // A busy rep's calendar: a year or two of meetings, a dozen series, a full fortnight ahead.
  typical: () => largeCalendar(now, { maxBytes: 300 * 1024, series: 12, ahead: 40 }),
  sample: () => sampleCalendar(fixture, { now }),
};
const chosen = process.argv.slice(2);
for (const name of chosen.length > 0 ? chosen : Object.keys(calendars)) {
  const make = calendars[name];
  if (!make) throw new Error(`No calendar named ${name}: ${Object.keys(calendars).join(", ")}`);
  measure(name, make());
}
