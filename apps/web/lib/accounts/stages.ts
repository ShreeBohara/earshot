// A deal's stage as its CRM names it (Phase 7 WP3). The mirror keeps a deal's stage as the CRM
// sends it: Attio's status UUID, HubSpot's stage id (a number in a custom pipeline), Twenty's
// option label (or its value, such as `PROPOSAL`, when the label was missing), and the demo CRM's
// own ids. Each connection's cached schema (`crm_connections.cached_schema`, `CrmSchema` in
// @earshot/crm) lists its stages with their labels. The read model (./load.ts) reads them once per
// request, and every stage it hands the pages goes through `resolveStage`: the CRM's label, and
// whether the stage closes its deal (./copy.ts's `isClosedStage`). Pure, so a node test covers it.
import { isClosedStage, UNLISTED_STAGE } from "./copy";

/** A stage one connection's cached schema lists. */
export interface KnownStage {
  readonly stageId: string;
  /** Null where the CRM has no pipelines. */
  readonly pipelineId: string | null;
  readonly label: string;
  /** Whether the CRM marks the stage closed, where its schema says (HubSpot's). */
  readonly closed?: boolean;
}

/** The stages each of a workspace's connections lists, by the connection's id. */
export type StageBook = ReadonlyMap<string, readonly KnownStage[]>;

/** A stage as the pages get it. */
export interface ShownStage {
  /**
   * The CRM's label. For the demo CRM, its own id, which the pages put in words
   * (`DEAL_STAGE_LABELS`); for an id no schema lists, the id when it's words, else
   * `UNLISTED_STAGE`, so an opaque id never shows.
   */
  readonly value: string;
  /** Whether the stage closes its deal. */
  readonly closed: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One character, tested alone: a letter in any script. */
const LETTER = /^\p{L}$/u;

/** Text with something in it, trimmed; null for anything else. */
function filled(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** Whether an id says nothing to a reader: a UUID, or no letter at all (HubSpot's "1234567"). */
export function isOpaqueId(id: string): boolean {
  if (UUID.test(id)) return true;
  for (const char of id) if (LETTER.test(char)) return false;
  return true;
}

/** The stages a cached schema's `stages` list. Anything without an id and a label is skipped. */
export function knownStages(stages: unknown): KnownStage[] {
  if (!Array.isArray(stages)) return [];
  const known: KnownStage[] = [];
  for (const item of stages) {
    if (item === null || typeof item !== "object") continue;
    const { stageId, pipelineId, label, closed } = item as Record<string, unknown>;
    const id = filled(stageId);
    const words = filled(label);
    if (id === null || words === null) continue;
    known.push({
      stageId: id,
      pipelineId: filled(pipelineId),
      label: words,
      ...(typeof closed === "boolean" ? { closed } : {}),
    });
  }
  return known;
}

/** The book of a workspace's connections: each with its cached schema's `stages`. */
export function stageBook(
  connections: Iterable<{ readonly id: string; readonly stages: unknown }>,
): StageBook {
  const book = new Map<string, readonly KnownStage[]>();
  for (const connection of connections) book.set(connection.id, knownStages(connection.stages));
  return book;
}

/**
 * The stage `id` names: by its id, in `pipelineId`'s pipeline when that has one (an id can be in
 * more than one), else the first the schema lists; failing that, by its label, which is how the
 * mirror keeps Twenty's stages.
 */
function findStage(
  stages: readonly KnownStage[],
  id: string,
  pipelineId: string | null,
): KnownStage | undefined {
  let first: KnownStage | undefined;
  for (const stage of stages) {
    if (stage.stageId !== id) continue;
    if (pipelineId === null || stage.pipelineId === pipelineId) return stage;
    first ??= stage;
  }
  return first ?? stages.find((stage) => stage.label === id);
}

/**
 * A deal's stage as the pages show it, from the `stage` its record holds (or a change to it):
 * `connectionId` is the record's connection, null for the demo CRM, which keeps its own ids; and
 * `pipelineId` the deal's pipeline, when the mirror holds one. Null when there's no stage.
 */
export function resolveStage(
  book: StageBook,
  connectionId: string | null,
  value: unknown,
  pipelineId: unknown = null,
): ShownStage | null {
  const id = typeof value === "number" && Number.isFinite(value) ? String(value) : filled(value);
  if (id === null) return null;
  if (connectionId === null) return { value: id, closed: isClosedStage({ id }) };
  const stage = findStage(book.get(connectionId) ?? [], id, filled(pipelineId));
  if (stage) {
    return {
      value: stage.label,
      closed: isClosedStage({ id: stage.stageId, label: stage.label, closed: stage.closed }),
    };
  }
  if (isOpaqueId(id)) return { value: UNLISTED_STAGE, closed: false };
  // An id no schema lists that is words reads as its words, as the label would.
  return { value: id, closed: isClosedStage({ id, label: id }) };
}
