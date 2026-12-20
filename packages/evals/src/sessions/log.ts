// A debrief script's run as the session log SessionDO writes (Phase 5 spec WP7 step 1; Phase 7
// WP3): the sample sets built offline from the 200 debriefs (`pilot.v1`, `accounts.v1`) share it,
// so both hold the same log shape. Per turn: the biased utterance, the proposals, the usage,
// `turn.completed`, then the second witness's utterance, its flags, and `turn.witnessed`; then
// `session.ended`, the recap when the set has one (`recap.created` and its usage, as SessionDO
// appends them after the end), and `session.sealed`. The clocks are fixed (the call time, the
// runner's utterance offsets, a latency of 0), and `withSetIds` numbers every id in order of use, so
// a rebuild is byte for byte the same.

import { LLM_MODELS, type RecapResult } from "@earshot/agent";
import type { EventEnvelope, ProposalCreatedV2, UtteranceFinalV2 } from "@earshot/core";
import { sessionContext } from "../session";
import type { ScriptRun } from "../understanding/run";

/** The speech-to-text provider the logs name: Phase 3's default. */
const SPEECH_TO_TEXT = { provider: "assemblyai", model: "universal-streaming-english" } as const;
/** The second witness the logs name (`@earshot/voice`'s `WITNESS_MODEL`). */
const WITNESS = { provider: "groq", model: "whisper-large-v3-turbo" } as const;
/** SessionDO seals 60 s after `end` (spec §4.3, target). */
const SEAL_GRACE_MS = 60_000;
/** When the recap's call returns after the end, on the sets' fixed clock. */
const RECAP_AFTER_MS = 2_000;

/** An event before the set gives it its ids and its place in the log. */
export type Draft = Omit<EventEnvelope, "id" | "sessionId" | "seq">;

/** Six decimal places: enough for a probability, and the same on every machine. */
export function round(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

export interface SessionDraftOptions {
  /** The proposal as the card receives it: the pilot's silent errors swap a few. */
  readonly proposal?: (proposal: ProposalCreatedV2) => ProposalCreatedV2;
  /** The debrief's recap, appended after `session.ended` and before the seal. */
  readonly recap?: RecapResult;
}

/** One session's events, as SessionDO writes them, with the run's own ids and the set's clocks. */
export function sessionDrafts(run: ScriptRun, options: SessionDraftOptions = {}): Draft[] {
  const { script } = run;
  const start = Date.parse(sessionContext(script).callTime);
  const at = (offsetMs: number) => new Date(start + offsetMs).toISOString();
  const llm = run.provider;
  const drafts: Draft[] = [
    {
      type: "session.started",
      schemaVersion: 1,
      ts: at(0),
      payload: {
        mode: "debrief",
        engine: "cascaded",
        providers: {
          speechToText: { ...SPEECH_TO_TEXT },
          llm: { provider: llm, model: LLM_MODELS[llm] },
        },
        startedAt: at(0),
      },
    },
  ];
  let costUsd = 0;
  let lastEndMs = 0;
  for (const turn of run.turns) {
    const biased: UtteranceFinalV2 = turn.utterances.biased;
    const unbiased: UtteranceFinalV2 = turn.utterances.unbiased;
    if (!turn.completed) throw new Error(`${script.id}: a turn without turn.completed`);
    lastEndMs = biased.endMs;
    drafts.push({
      type: "utterance.final",
      schemaVersion: 2,
      ts: at(biased.endMs + 300),
      payload: { ...biased },
    });
    const done = at(biased.endMs + 1_500);
    for (const proposal of turn.biased) {
      drafts.push({
        type: "proposal.created",
        schemaVersion: 2,
        ts: done,
        payload: (options.proposal ? options.proposal(proposal) : proposal) as unknown as Record<
          string,
          unknown
        >,
      });
    }
    if (turn.usage) {
      costUsd += turn.usage.costUsd;
      drafts.push({
        type: "usage.recorded",
        schemaVersion: 1,
        ts: done,
        payload: { ...turn.usage },
      });
    }
    drafts.push({
      type: "turn.completed",
      schemaVersion: 1,
      ts: done,
      payload: { ...turn.completed },
    });
    const witnessed = at(biased.endMs + 2_100);
    drafts.push({
      type: "utterance.final",
      schemaVersion: 2,
      ts: witnessed,
      payload: { ...unbiased },
    });
    for (const flagged of turn.flagged) {
      drafts.push({
        type: "proposal.flagged",
        schemaVersion: 1,
        ts: witnessed,
        payload: flagged as unknown as Record<string, unknown>,
      });
    }
    drafts.push({
      type: "turn.witnessed",
      schemaVersion: 1,
      ts: witnessed,
      payload: {
        turnId: turn.completed.turnId,
        outcome: "compared",
        provider: WITNESS.provider,
        model: WITNESS.model,
        utteranceIds: [unbiased.utteranceId],
        conflicts: turn.flagged.length,
        latencyMs: null,
        reason: null,
      },
    });
  }
  const endedAt = at(lastEndMs + 4_000);
  const sealedAt = new Date(Date.parse(endedAt) + SEAL_GRACE_MS).toISOString();
  drafts.push({
    type: "session.ended",
    schemaVersion: 1,
    ts: endedAt,
    payload: { endedAt, costUsd: round(costUsd) },
  });
  if (options.recap) {
    const recapAt = new Date(Date.parse(endedAt) + RECAP_AFTER_MS).toISOString();
    drafts.push({
      type: "recap.created",
      schemaVersion: 1,
      ts: recapAt,
      payload: { ...options.recap.recap } as unknown as Record<string, unknown>,
    });
    if (options.recap.usage) {
      drafts.push({
        type: "usage.recorded",
        schemaVersion: 1,
        ts: recapAt,
        payload: { ...options.recap.usage },
      });
    }
  }
  drafts.push({
    type: "session.sealed",
    schemaVersion: 1,
    ts: sealedAt,
    payload: { sealedAt, by: "session" },
  });
  return drafts;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Every UUID in a payload, in canonical key order (as `toJsonl` writes it). */
function uuidsIn(value: unknown, into: string[]): void {
  if (typeof value === "string") {
    if (UUID.test(value)) into.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) uuidsIn(item, into);
  } else if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record).sort()) uuidsIn(record[key], into);
  }
}

function rewriteIds(value: unknown, ids: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") return ids.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => rewriteIds(item, ids));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, rewriteIds(item, ids)]),
    );
  }
  return value;
}

/**
 * The session's events with the set's ids: the session `idOf(0)`, then each event and each id its
 * payload names, numbered in the order the log first uses them. Returns the map too, so a manifest
 * can name the proposals by their new ids.
 */
export function withSetIds(
  drafts: readonly Draft[],
  idOf: (n: number) => string,
): { events: EventEnvelope[]; ids: Map<string, string> } {
  const sessionId = idOf(0);
  const ids = new Map<string, string>();
  let next = 1;
  const events = drafts.map((draft, seq) => {
    const id = idOf(next++);
    const found: string[] = [];
    uuidsIn(draft.payload, found);
    for (const original of found) if (!ids.has(original)) ids.set(original, idOf(next++));
    return {
      id,
      sessionId,
      seq,
      type: draft.type,
      schemaVersion: draft.schemaVersion,
      ts: draft.ts,
      payload: rewriteIds(draft.payload, ids) as Record<string, unknown>,
    };
  });
  return { events, ids };
}
