// The eval's live mode (EARSHOT_EVAL_MODE=live; spec WP11 step 8), run only by the eval-live
// workflow or by hand with keys in the environment. The same scripts and WAVs, on real providers:
// the keys go into Settings → Keys on this device, the capture screen runs on the pair picked,
// and the page's clock is pinned to the script's call time and time zone, since its expected
// dates ("by Friday") count from them. No traces, video, or screenshots, which could hold a key.
//
// The run is paced for free plans. Groq's allows 8,000 tokens a minute, about one turn, so every
// model call waits its turn: the WAV gets silence between lines (`spaced`), and the recap and the
// next debrief wait too. AssemblyAI's allows 5 new streams a minute, so a session that would open a
// sixth waits. Runs are serial (--workers=1), so one clock and one counter will do.
//
// EARSHOT_EVAL_REHEARSAL=1 answers for the providers in the browser: no keys, $0 (rehearsal.ts).
import { readFileSync, writeFileSync } from "node:fs";
import {
  type DebriefScript,
  type DebriefTiming,
  debrief,
  type LivePair,
  llmGapMs,
  parseLiveScripts,
  parsePairs,
  scriptAccount,
  streamDelayMs,
} from "@earshot/evals";
import { expect, type Page } from "@playwright/test";
import { WITNESS_SETTING_KEY } from "../../lib/capture/witness";
import { REHEARSAL, rehearsalKey } from "./rehearsal";
import type { Fixture, SessionTap } from "./support";

export const LIVE = process.env.EARSHOT_EVAL_MODE === "live";

/** EVAL_LIVE_WITNESS=1: the second witness listens too, on the same Groq key. */
export const WITNESS = process.env.EVAL_LIVE_WITNESS === "1";

/**
 * A rep chooses the account before Start, and the scripts assume theirs is open, so a run chooses it
 * too. EVAL_LIVE_ACCOUNT=0 runs without one, as when a rep skips the question.
 */
export const ACCOUNT = process.env.EVAL_LIVE_ACCOUNT !== "0";

/** The account a run of `script` chooses, by name; null for none. */
export const accountFor = (script: DebriefScript) => (ACCOUNT ? scriptAccount(script) : null);

/** EARSHOT_EVAL_SCRIPTS, or the set that fits a day of Groq's free plan. */
export function liveScripts(): DebriefScript[] {
  return parseLiveScripts(process.env.EARSHOT_EVAL_SCRIPTS).map(debrief);
}

/** EVAL_LIVE_PAIRS, or Deepgram Nova-3 with Groq. */
export function livePairs(): LivePair[] {
  return parsePairs(process.env.EVAL_LIVE_PAIRS);
}

const KEY_VARIABLES: Readonly<Record<string, string>> = {
  assemblyai: "EVAL_ASSEMBLYAI_KEY",
  deepgram: "EVAL_DEEPGRAM_KEY",
  anthropic: "EVAL_ANTHROPIC_KEY",
  groq: "EVAL_GROQ_KEY",
};

/** The capture screen's picker options (lib/capture/providers.ts), by provider and model. */
const STT_OPTIONS: Readonly<Record<string, string>> = {
  "assemblyai/universal-streaming-english": "assemblyai",
  "deepgram/nova-3": "deepgram-nova3",
  "deepgram/flux-general-en": "deepgram-flux",
};
const LLM_OPTIONS: Readonly<Record<string, string>> = {
  "anthropic/claude-haiku-5-5": "anthropic",
  "groq/openai/gpt-oss-120b": "groq",
};

const KEY_LABEL = "eval";

/** Saves the pair's two keys on this device, from the environment. */
export async function addKeys(page: Page, pair: LivePair): Promise<void> {
  await page.goto("/settings/keys");
  // The witness runs on Groq Whisper, whichever model reads the words.
  const providers = new Set([pair.stt.provider, pair.llm.provider, ...(WITNESS ? ["groq"] : [])]);
  for (const provider of providers) {
    const variable = KEY_VARIABLES[provider];
    const key = REHEARSAL ? rehearsalKey(provider) : variable ? process.env[variable] : undefined;
    if (!variable || !key) throw new Error(`${variable ?? `a key for ${provider}`} isn't set`);
    await page.getByLabel("Provider", { exact: true }).selectOption(provider);
    await page.getByLabel("Label", { exact: true }).fill(KEY_LABEL);
    await page.getByLabel("Key", { exact: true }).fill(key);
    await page.getByRole("button", { name: "Check and save" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved on this device" })).toBeVisible({
      timeout: 30_000,
    });
  }
}

/**
 * Opens the capture screen at the script's call time, on the pair's providers, with the script's
 * account chosen.
 */
export async function openLiveCapture(
  page: Page,
  pair: LivePair,
  script: DebriefScript,
): Promise<void> {
  const stt = STT_OPTIONS[`${pair.stt.provider}/${pair.stt.model}`];
  const llm = LLM_OPTIONS[`${pair.llm.provider}/${pair.llm.model}`];
  if (!stt || !llm) throw new Error("the capture screen offers no such provider pair");
  // Answered here, or the screen asks once about the second witness.
  await page.evaluate(([name, value]) => localStorage.setItem(name, value), [
    WITNESS_SETTING_KEY,
    WITNESS ? "groq" : "off",
  ] as const);
  await page.clock.setFixedTime(new Date(script.callTime));
  await page.goto("/capture");
  await expect(page.getByRole("heading", { level: 1, name: "Debrief" })).toBeVisible();
  await page.getByLabel("Speech-to-text").selectOption(`${stt}:${KEY_LABEL}`);
  await page.getByLabel("Model").selectOption(`${llm}:${KEY_LABEL}`);
  const account = accountFor(script);
  if (account) await chooseAccount(page, account);
  await expect(page.getByRole("button", { name: "Start debrief" })).toBeEnabled();
  await compileStart(page);
}

/**
 * Has `next dev` compile the route Start calls, with a request it refuses. The microphone's file
 * plays from the moment Start opens it, so a compile then would lose the first debrief's first line
 * (CI's eval has its smoke test to do this).
 */
async function compileStart(page: Page): Promise<void> {
  const response = await page.request.post("/api/sessions", { data: {}, timeout: 180_000 });
  if (response.ok()) throw new Error("POST /api/sessions took a request with nothing in it");
}

/** Chooses an account as a rep does: its name in the start screen's search, then the match. */
async function chooseAccount(page: Page, name: string): Promise<void> {
  await page.getByRole("combobox", { name: "Which account was this call with?" }).fill(name);
  await page
    .getByRole("option")
    .filter({ has: page.getByText(name, { exact: true }) })
    // The first search under `next dev` waits for its route to compile.
    .click({ timeout: 120_000 });
  await expect(page.getByRole("button", { name: `Remove ${name}`, exact: true })).toBeVisible();
}

const streamsOpened: number[] = [];

/** Waits, if need be, so the session about to start opens at most the 5th stream this minute. */
export async function beforeStreamOpens(pair: LivePair): Promise<void> {
  if (pair.stt.provider !== "assemblyai") return;
  const wait = streamDelayMs(streamsOpened, Date.now());
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  streamsOpened.push(Date.now());
}

let lastModelCallAt = Number.NEGATIVE_INFINITY;

/** Notes that a turn or a recap just asked the model something. */
export function modelCalled(): void {
  lastModelCallAt = Date.now();
}

export const gapMs = (pair: LivePair) => llmGapMs(pair, process.env.EVAL_LIVE_GROQ_TPM);

/** Waits until the pair's model may be called again. */
export async function beforeModelCall(pair: LivePair): Promise<void> {
  const wait = lastModelCallAt + gapMs(pair) - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
}

/**
 * Silence before the first line. `next dev` compiles as the first debrief starts, and a press that
 * comes late loses the start of its line, which would count as words misheard.
 */
const LEAD_IN_MS = 6_000;

/**
 * `fx` with silence added before the first turn, and between turns so each ends at least `gap` ms
 * after the one before: a turn's model call goes out when its line ends. The new WAV is written to
 * `file`.
 */
export function spaced(fx: Fixture, gap: number, file: string): Fixture {
  const wav = readFileSync(fx.wav);
  const data = wav.indexOf("data", 12, "latin1");
  if (data < 0 || wav.readUInt16LE(22) !== 1 || wav.readUInt16LE(34) !== 16) {
    throw new Error(`${fx.wav} isn't mono 16-bit PCM`);
  }
  const bytesPerMs = (wav.readUInt32LE(24) * 2) / 1000;
  const parts: Buffer[] = [];
  let from = data + 8;
  let added = 0;
  const turns: DebriefTiming["turns"] = fx.timing.turns.map((turn, index) => {
    const before = fx.timing.turns[index - 1];
    const pad = before
      ? Math.max(0, Math.ceil(gap - (turn.endMs - before.endMs)))
      : Math.max(0, LEAD_IN_MS - turn.startMs);
    const at = data + 8 + Math.round(((before?.endMs ?? 0) + turn.startMs) / 2) * bytesPerMs;
    parts.push(wav.subarray(from, at), Buffer.alloc(pad * bytesPerMs));
    from = at;
    added += pad;
    const shift = added;
    return {
      ...turn,
      startMs: turn.startMs + shift,
      endMs: turn.endMs + shift,
      words: turn.words.map((word) => ({
        ...word,
        startMs: word.startMs + shift,
        endMs: word.endMs + shift,
      })),
    };
  });
  const sound = Buffer.concat([
    ...parts,
    wav.subarray(from, data + 8 + wav.readUInt32LE(data + 4)),
  ]);
  const header = Buffer.from(wav.subarray(0, data + 8));
  header.writeUInt32LE(sound.length, data + 4);
  header.writeUInt32LE(header.length - 8 + sound.length, 4);
  writeFileSync(file, Buffer.concat([header, sound]));
  return {
    ...fx,
    wav: file,
    timing: { ...fx.timing, turns, durationMs: fx.timing.durationMs + added },
  };
}

/** Ends the debrief as a rep does, so it writes its recap, and waits for the last costs. */
export async function endDebrief(page: Page, tap: SessionTap): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: "Debrief ended" })).toBeVisible({
    timeout: 30_000,
  });
  modelCalled();
  await expect
    .poll(() => tap.events().some((event) => event.type === "recap.created"), { timeout: 30_000 })
    .toBe(true);
  // The recap's usage is written with it, and speech-to-text's when its socket closes.
  await page.waitForTimeout(1_000);
}
