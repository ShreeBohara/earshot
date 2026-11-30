// Twenty, the reference adapter (Phase 6 spec §4.3's Twenty column, §4.4, §4.7, decisions 7, 8, 10,
// and 17; docs/adr/0042), built against Twenty v2.63.0 in Docker. `provider: "twenty"`: companies,
// people (contacts), opportunities (deals), notes, and tasks; no meetings, so a meeting is a note.
// Its I/O goes only through the connection's `fetch`:
//
// | What | Twenty's API |
// |---|---|
// | A record's create, update, read | `POST /rest/<plural>`, `PATCH`/`GET /rest/<plural>/<id>` |
// | A person's or an opportunity's company | `PATCH` of its `companyId` |
// | A note's or a task's record | `POST /rest/noteTargets` or `/rest/taskTargets` |
// | A write's first try | `GET /rest/<plural>/<id>` (`client_id`), or a list filtered by `earshotWriteId` (`readback`) |
// | `verify` | one company, and the workspace (`currentWorkspace` on `/metadata`) |
// | `schema` | stages and the marker field (metadata API), workspace members |
// | `changes` | each kind by `updatedAt`, merged into one order, with a cursor per record (`/graphql`) |
//
// Two idempotency modes, both implemented and selectable (decision 7, §4.4): `client_id`, the
// default, gives each create an id from its marker, so a retry's create collides (Twenty answers a
// 400) and a read by that id finds the first try; `readback` puts the marker in the
// `earshotWriteId` field made at connect and reads it back with a filtered list (a database query,
// consistent at once) before creating. Pure: no Node APIs and no testing code.
import type { CrmObject, ExternalRef, FieldValue } from "@earshot/core";
import type {
  ChangePage,
  CrmAdapter,
  CrmChange,
  CrmContext,
  CrmSchema,
  CrmValue,
  PlannedWrite,
  WriteOutcome,
  WriteRef,
} from "../adapter";
import { CrmError } from "../errors";
import { buildPlan, type CheckedField, type PlanColumn } from "../plan/table";
import { outcomeRef, previewOf, previewRef, type RequestSpec } from "../render";
import {
  externalRef,
  filterValue,
  graphql,
  listPath,
  metadataOf,
  objectMetadata,
  ok,
  recordOf,
  recordsOf,
  send,
  stagesOf,
  type TwentyRecord,
  UUID_SHAPE,
} from "./api";
import {
  isDuplicateEntry,
  TWENTY_CRM_NAME,
  type TwentyAnswer,
  twentyErrorOf,
} from "./errors";
import {
  isTwentyObject,
  TWENTY_ASSOCIATIONS,
  TWENTY_CHANGES_OVERLAP_MS,
  TWENTY_CHANGES_PAGE,
  TWENTY_COMPANY_LINK,
  TWENTY_DEFAULT_IDEMPOTENCY,
  TWENTY_MARKER_FIELD,
  TWENTY_MAX_PAGE,
  TWENTY_NAMES,
  TWENTY_TARGET_FIELDS,
  TWENTY_TARGETS,
  type TwentyIdempotency,
  type TwentyObject,
  twentyCapabilities,
} from "./schema";
import {
  amountOf,
  dayOf,
  emailOf,
  noteTitle,
  personNameOf,
  phoneOf,
  scalarOf,
  textOrNull,
  twentyAmount,
  twentyCloseDate,
  twentyRecordId,
} from "./values";

/** How a Twenty adapter is set up: its idempotency mode, and how `changes` pages. */
export interface TwentyAdapterOptions {
  /** `client_id` by default (ADR-0042). */
  readonly idempotency?: TwentyIdempotency;
  /** Records a page of `changes` holds, per kind and in all: 1 to 200, 60 by default. */
  readonly changesPageSize?: number;
  /** How far back each new pass of `changes` reads before its watermark, in ms (default 60 s). */
  readonly changesOverlapMs?: number;
}

/** A deal's or a contact's checked field, by Twenty's field for it. */
const CHECK_FIELD: Readonly<Record<CheckedField, string>> = {
  stage: "stage",
  amount: "amount",
  closeDate: "closeDate",
  title: "jobTitle",
  email: "emails",
  phone: "phones",
};

/** Properties without the ones a write doesn't hold. */
function defined(values: Readonly<Record<string, CrmValue | undefined>>): Record<string, CrmValue> {
  return Object.fromEntries(
    Object.entries(values).filter((entry): entry is [string, CrmValue] => entry[1] !== undefined),
  );
}

/**
 * Twenty's column of §4.3's table: a person's name in its two parts, an email and a phone in
 * Twenty's composite fields (a phone as said, which Twenty checks and splits), an opportunity's
 * stage by its value, its amount in micros, and its close date at noon UTC; a note's title from
 * its text and its body as markdown; a task's body, due time, status, and assignee (a workspace
 * member). In `readback` mode each record and activity carries its marker in `earshotWriteId`.
 */
export function twentyColumn(idempotency: TwentyIdempotency): PlanColumn {
  const marked = (marker: string): Record<string, CrmValue> =>
    idempotency === "readback" ? { [TWENTY_MARKER_FIELD]: marker } : {};
  return {
    crm: TWENTY_CRM_NAME,
    capabilities: twentyCapabilities(idempotency),
    properties(draft, marker) {
      switch (draft.object) {
        case "company":
          return { name: draft.values.name, ...marked(marker) };
        case "contact": {
          const { values } = draft;
          const details = defined({
            jobTitle: values.title,
            emails: values.email === undefined ? undefined : { primaryEmail: values.email },
            phones: values.phone === undefined ? undefined : { primaryPhoneNumber: values.phone },
          });
          if (draft.op === "update") return details;
          return {
            name: { firstName: values.firstName ?? values.name ?? "", lastName: values.lastName ?? "" },
            ...details,
            ...marked(marker),
          };
        }
        case "deal": {
          const { values } = draft;
          const changes = defined({
            stage: values.stage?.stageId,
            amount: values.amount === undefined ? undefined : twentyAmount(values.amount),
            closeDate: values.closeDate === undefined ? undefined : twentyCloseDate(values.closeDate),
          });
          if (draft.op === "update") return changes;
          return { name: values.name ?? "", ...changes, ...marked(marker) };
        }
        case "note":
          return {
            title: noteTitle(draft.values.body),
            bodyV2: { markdown: draft.values.body },
            ...marked(marker),
          };
        case "task":
          return defined({
            title: draft.values.title,
            bodyV2: { markdown: draft.values.body },
            dueAt: draft.values.dueAt,
            status: "TODO",
            assigneeId: draft.values.ownerId ?? undefined,
            ...marked(marker),
          });
        case "meeting":
          throw new TypeError("Twenty has no meetings: a meeting is planned as a note");
      }
    },
    checkField: (_object, field) => CHECK_FIELD[field],
  };
}

/** An object's Twenty names; a `TypeError` for one the adapter never writes (a caller's bug). */
function namesOf(object: CrmObject): { plural: string; singular: string } {
  if (!isTwentyObject(object)) throw new TypeError(`Twenty holds no ${object}s`);
  return TWENTY_NAMES[object];
}

/**
 * A write's requests, from the refs it points at: what both `requests()` and `execute` build from.
 * A create posts the record (with its id from the marker in `client_id` mode); an update patches
 * it; an association patches a person's or an opportunity's `companyId`, or posts a note's or a
 * task's target (with its own id from the marker in `client_id` mode).
 */
export function twentySpecs(
  write: PlannedWrite,
  refOf: (ref: WriteRef) => ExternalRef,
  idempotency: TwentyIdempotency,
): RequestSpec[] {
  switch (write.op) {
    case "create": {
      const { plural } = namesOf(write.object);
      const body: Record<string, CrmValue> =
        idempotency === "client_id"
          ? { id: twentyRecordId(write.marker), ...write.properties }
          : { ...write.properties };
      return [{ method: "POST", path: `/rest/${plural}`, body }];
    }
    case "update": {
      if (write.ref === null) throw new TypeError("an update names its record");
      const ref = refOf(write.ref);
      return [
        {
          method: "PATCH",
          path: `/rest/${namesOf(ref.object).plural}/${encodeURIComponent(ref.id)}`,
          body: { ...write.properties },
        },
      ];
    }
    case "associate": {
      if (write.ref === null) throw new TypeError("an association names the record it's from");
      const from = refOf(write.ref);
      return write.associate.map((link, index): RequestSpec => {
        const to = refOf(link.to);
        if (link.type === TWENTY_COMPANY_LINK) {
          return {
            method: "PATCH",
            path: `/rest/${namesOf(from.object).plural}/${encodeURIComponent(from.id)}`,
            body: { [TWENTY_COMPANY_LINK]: to.id },
          };
        }
        if (from.object !== "note" && from.object !== "task") {
          throw new TypeError(`a ${from.object} links to a record only by its company`);
        }
        if (!Object.values(TWENTY_TARGET_FIELDS).includes(String(link.type) as never)) {
          throw new TypeError(`${String(link.type)} isn't one of Twenty's target fields`);
        }
        const target = TWENTY_TARGETS[from.object];
        const body: Record<string, CrmValue> =
          idempotency === "client_id" ? { id: twentyRecordId(write.marker, index) } : {};
        body[target.parent] = from.id;
        body[String(link.type)] = to.id;
        return { method: "POST", path: `/rest/${target.plural}`, body };
      });
    }
  }
}

/** A field of a Twenty record in the form the mirror holds it, and a live check compares. */
function valueOf(
  object: CrmObject,
  field: string,
  record: TwentyRecord,
  labels: ReadonlyMap<string, string> | null,
): FieldValue {
  const raw = record[field];
  switch (field) {
    case "stage":
      // A stage reads by its label, as the mirror shows it (§4.3); one with no option left reads
      // by its value, which no label matches, so the check errs toward asking again.
      return typeof raw === "string" ? (labels?.get(raw) ?? raw) : null;
    case "amount":
      return amountOf(raw);
    case "closeDate":
      return dayOf(raw);
    case "emails":
      return emailOf(raw);
    case "phones":
      return phoneOf(raw);
    case "jobTitle":
      return textOrNull(raw);
    case "name":
      return object === "contact" ? personNameOf(raw) : textOrNull(raw);
    default:
      return scalarOf(raw);
  }
}

/** The kinds `changes` reads, in the order ties are broken. */
const CHANGE_KINDS = ["company", "contact", "deal"] as const;
type ChangeKind = (typeof CHANGE_KINDS)[number];

/** Each kind's list query on `/graphql`: its root field, its type's name, and what it selects. */
const CHANGE_LISTS: Readonly<Record<ChangeKind, { root: string; type: string; select: string }>> = {
  company: { root: "companies", type: "Company", select: "id name updatedAt" },
  contact: {
    root: "people",
    type: "Person",
    select:
      "id name { firstName lastName } emails { primaryEmail } phones { primaryPhoneNumber primaryPhoneCallingCode } jobTitle updatedAt",
  },
  deal: {
    root: "opportunities",
    type: "Opportunity",
    select: "id name stage amount { amountMicros currencyCode } closeDate updatedAt",
  },
};

/** A kind's list query: its records changed since a time, oldest first, a cursor on each. */
export function changesQuery(kind: ChangeKind): string {
  const list = CHANGE_LISTS[kind];
  return `query EarshotChanges($filter: ${list.type}FilterInput, $orderBy: [${list.type}OrderByInput], $first: Int, $after: String) { ${list.root}(filter: $filter, orderBy: $orderBy, first: $first, after: $after) { edges { cursor node { ${list.select} } } pageInfo { hasNextPage endCursor } } }`;
}

/**
 * Where `changes` stands: between passes, the watermark (the latest change it has read); within a
 * pass, the pass's lower bound, the latest change emitted so far, each kind's cursor after its last
 * emitted record, and the kinds read to their end.
 */
interface ChangeState {
  readonly v: 1;
  readonly watermark: string | null;
  readonly pass: {
    readonly since: string | null;
    readonly mark: string | null;
    readonly after: Partial<Record<ChangeKind, string>>;
    readonly done: readonly ChangeKind[];
  } | null;
}

function encodeCursor(state: ChangeState): string {
  return btoa(JSON.stringify(state)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** A cursor this adapter made; null for one it can't read (a pass then starts from the beginning). */
function decodeCursor(cursor: string | null): ChangeState | null {
  if (cursor === null || cursor === "") return null;
  try {
    const padded = cursor.replaceAll("-", "+").replaceAll("_", "/");
    const state = JSON.parse(atob(padded + "=".repeat((4 - (padded.length % 4)) % 4))) as ChangeState;
    return state?.v === 1 ? state : null;
  } catch {
    return null;
  }
}

/** The later of two times, either possibly none. */
function later(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

/** A record `changes` read: its kind, the cursor after it, and the record. */
interface ChangeRow {
  readonly kind: ChangeKind;
  readonly cursor: string;
  readonly node: TwentyRecord & { readonly updatedAt: string };
  readonly order: number;
}

/**
 * The Twenty adapter, in the idempotency mode its options name (`client_id` by default). Its I/O
 * goes only through `ctx.fetch`; it reads a CRM's message only to tell errors apart, and never
 * quotes one.
 */
export function twentyAdapter(options: TwentyAdapterOptions = {}): CrmAdapter {
  const idempotency = options.idempotency ?? TWENTY_DEFAULT_IDEMPOTENCY;
  const pageSize = options.changesPageSize ?? TWENTY_CHANGES_PAGE;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > TWENTY_MAX_PAGE) {
    throw new RangeError(`a page of changes holds 1 to ${TWENTY_MAX_PAGE} records`);
  }
  const overlapMs = options.changesOverlapMs ?? TWENTY_CHANGES_OVERLAP_MS;
  const column = twentyColumn(idempotency);
  const capabilities = column.capabilities;

  /** Value → label for every opportunity stage, from the metadata API. */
  async function stageLabels(ctx: CrmContext): Promise<Map<string, string>> {
    return new Map(stagesOf(await metadataOf(ctx)).map((stage) => [stage.value, stage.label]));
  }

  /** A write's first try, found by its marker: by its id, or by a filtered list. */
  async function lookup(write: PlannedWrite, ctx: CrmContext): Promise<ExternalRef | null> {
    const object = write.object as TwentyObject;
    const { plural } = namesOf(object);
    if (idempotency === "client_id") {
      const answer = await send(
        { method: "GET", path: `/rest/${plural}/${twentyRecordId(write.marker)}` },
        ctx,
        "read",
      );
      if (answer.status === 404) return null;
      if (!ok(answer)) throw twentyErrorOf(answer, object);
      return externalRef(ctx, object, recordOf(answer.body).id);
    }
    const answer = await send(
      {
        method: "GET",
        path: listPath(plural, `${TWENTY_MARKER_FIELD}[eq]:${filterValue(write.marker)}`, 2),
      },
      ctx,
      "read",
    );
    if (!ok(answer)) throw twentyErrorOf(answer, object);
    const [found] = recordsOf(answer.body);
    return found === undefined ? null : externalRef(ctx, object, found.id);
  }

  /** Whether a note or a task already links to a record: its target, by the pair (Twenty keeps one). */
  async function hasTarget(
    from: ExternalRef,
    field: string,
    to: ExternalRef,
    ctx: CrmContext,
  ): Promise<boolean> {
    const target = TWENTY_TARGETS[from.object as "note" | "task"];
    const filter = `and(${target.parent}[eq]:${filterValue(from.id)},${field}[eq]:${filterValue(to.id)})`;
    const answer = await send({ method: "GET", path: listPath(target.plural, filter, 1) }, ctx, "read");
    if (!ok(answer)) throw twentyErrorOf(answer, from.object);
    return recordsOf(answer.body).length > 0;
  }

  /** The person other than `self` whose email is this one, any case; null when none. */
  async function emailHolder(
    email: string,
    self: string | null,
    ctx: CrmContext,
  ): Promise<ExternalRef | null> {
    // A value that could upset the filter's syntax isn't looked up.
    if (/["\\,()]/.test(email)) return null;
    for (const op of ["eq", "ilike"] as const) {
      const answer = await send(
        { method: "GET", path: listPath("people", `emails.primaryEmail[${op}]:${filterValue(email)}`, 5) },
        ctx,
        "read",
      );
      if (!ok(answer)) return null;
      const holder = recordsOf(answer.body).find(
        (person) => person.id !== self && emailOf(person.emails)?.toLowerCase() === email.toLowerCase(),
      );
      if (holder) return externalRef(ctx, "contact", holder.id);
    }
    return null;
  }

  /** The error a write's answer maps to: a taken email is `duplicate`, with the person who has it. */
  async function writeError(
    answer: TwentyAnswer,
    write: PlannedWrite,
    self: string | null,
    ctx: CrmContext,
  ): Promise<CrmError> {
    const email = (write.properties.emails as { primaryEmail?: unknown } | undefined)?.primaryEmail;
    if (
      answer.status === 400 &&
      write.object === "contact" &&
      typeof email === "string" &&
      isDuplicateEntry(answer.body)
    ) {
      const holder = await emailHolder(email, self, ctx);
      if (holder !== null) return twentyErrorOf(answer, "contact", holder);
    }
    return twentyErrorOf(answer, write.object);
  }

  return {
    provider: "twenty",
    capabilities,
    plan: (input) => buildPlan(input, column),
    requests(plan, ctx) {
      return plan.writes.flatMap((write) =>
        twentySpecs(write, (ref) => previewRef(ref, plan), idempotency).map((spec) =>
          previewOf(spec, ctx, { credential: true }),
        ),
      );
    },
    async verify(ctx) {
      const list = await send({ method: "GET", path: "/rest/companies?limit=1" }, ctx, "read");
      if (!ok(list)) throw twentyErrorOf(list, null);
      const data = await graphql(
        ctx,
        "/metadata",
        "query EarshotWorkspace { currentWorkspace { id displayName } }",
      );
      const workspace = data.currentWorkspace as { id?: unknown; displayName?: unknown } | null;
      if (typeof workspace?.id !== "string") {
        throw new CrmError("unknown", `${TWENTY_CRM_NAME} answered without its workspace`);
      }
      return {
        accountId: workspace.id,
        accountName: textOrNull(workspace.displayName),
        // Twenty's API keys belong to the workspace: writes show the key's name, and a key can't
        // read who it is.
        actor: null,
        scopes: [],
      };
    },
    async schema(ctx): Promise<CrmSchema> {
      const metadata = await metadataOf(ctx);
      const members = await send(
        { method: "GET", path: `/rest/workspaceMembers?limit=${TWENTY_MAX_PAGE}` },
        ctx,
        "read",
      );
      if (!ok(members)) throw twentyErrorOf(members, null);
      return {
        stages: stagesOf(metadata).map((stage) => ({
          stageId: stage.value,
          pipelineId: null,
          label: stage.label,
        })),
        owners: recordsOf(members.body).map((member) => ({
          ownerId: member.id,
          email: textOrNull(member.userEmail),
          name: personNameOf(member.name),
        })),
        associations: TWENTY_ASSOCIATIONS,
        properties: (Object.keys(TWENTY_NAMES) as TwentyObject[]).flatMap((object) =>
          objectMetadata(metadata, object)?.fields.some((field) => field.name === TWENTY_MARKER_FIELD)
            ? [{ object, name: TWENTY_MARKER_FIELD, unique: false }]
            : [],
        ),
      };
    },
    async get(ref, fields, ctx) {
      if (!isTwentyObject(ref.object) || !UUID_SHAPE.test(ref.id)) return null;
      const answer = await send(
        { method: "GET", path: `/rest/${namesOf(ref.object).plural}/${encodeURIComponent(ref.id)}` },
        ctx,
        "read",
      );
      if (answer.status === 404) return null;
      if (!ok(answer)) throw twentyErrorOf(answer, ref.object);
      const record = recordOf(answer.body);
      const labels = ref.object === "deal" && fields.includes("stage") ? await stageLabels(ctx) : null;
      const values: Record<string, FieldValue> = {};
      for (const field of fields) values[field] = valueOf(ref.object, field, record, labels);
      return { ref: externalRef(ctx, ref.object, record.id), values };
    },
    async reconcile(write, _done, ctx) {
      if (write.op !== "create") return null;
      const found = await lookup(write, ctx);
      return found === null ? null : { index: write.index, op: "found", ref: found };
    },
    async execute(write, done, ctx): Promise<WriteOutcome> {
      const specs = twentySpecs(write, (ref) => outcomeRef(ref, done), idempotency);
      switch (write.op) {
        case "create": {
          if (idempotency === "readback") {
            const found = await lookup(write, ctx);
            if (found !== null) return { index: write.index, op: "found", ref: found };
          }
          const answer = await send(specs[0] as RequestSpec, ctx, "write");
          if (ok(answer)) {
            const object = write.object as TwentyObject;
            return { index: write.index, op: "created", ref: externalRef(ctx, object, recordOf(answer.body).id) };
          }
          // A retry's create collides with its first try's id: read it, and report it found.
          if (idempotency === "client_id" && (answer.status === 400 || answer.status === 409)) {
            const found = await lookup(write, ctx);
            if (found !== null) return { index: write.index, op: "found", ref: found };
          }
          throw await writeError(answer, write, null, ctx);
        }
        case "update": {
          const ref = outcomeRef(write.ref as WriteRef, done);
          if (!UUID_SHAPE.test(ref.id)) {
            throw new CrmError("not_found", `${TWENTY_CRM_NAME} has no such record`);
          }
          const answer = await send(specs[0] as RequestSpec, ctx, "write");
          if (!ok(answer)) throw await writeError(answer, write, ref.id, ctx);
          return {
            index: write.index,
            op: "updated",
            ref: externalRef(ctx, ref.object as TwentyObject, recordOf(answer.body).id),
          };
        }
        case "associate": {
          const from = outcomeRef(write.ref as WriteRef, done);
          for (const [index, link] of write.associate.entries()) {
            const spec = specs[index] as RequestSpec;
            if (link.type === TWENTY_COMPANY_LINK) {
              const answer = await send(spec, ctx, "write");
              if (!ok(answer)) throw twentyErrorOf(answer, from.object);
              continue;
            }
            const to = outcomeRef(link.to, done);
            const field = String(link.type);
            if (idempotency === "readback" && (await hasTarget(from, field, to, ctx))) continue;
            const answer = await send(spec, ctx, "write");
            if (ok(answer)) continue;
            // A retry's target collides with its first try (by id or by the pair): it's there.
            if (
              (answer.status === 400 || answer.status === 409) &&
              isDuplicateEntry(answer.body) &&
              (await hasTarget(from, field, to, ctx))
            ) {
              continue;
            }
            throw twentyErrorOf(answer, from.object);
          }
          return { index: write.index, op: "associated", ref: from };
        }
      }
    },
    async changes(cursor, ctx): Promise<ChangePage> {
      const state = decodeCursor(cursor) ?? { v: 1, watermark: null, pass: null };
      const pass = state.pass ?? {
        since:
          state.watermark === null
            ? null
            : new Date(Date.parse(state.watermark) - overlapMs).toISOString(),
        mark: state.watermark,
        after: {},
        done: [],
      };
      const rows: ChangeRow[] = [];
      const read = new Map<ChangeKind, { more: boolean; count: number; lastAt: number }>();
      for (const kind of CHANGE_KINDS) {
        if (pass.done.includes(kind)) continue;
        const after = pass.after[kind];
        const data = await graphql(ctx, "/graphql", changesQuery(kind), {
          ...(pass.since === null ? {} : { filter: { updatedAt: { gte: pass.since } } }),
          orderBy: [{ updatedAt: "AscNullsFirst" }, { id: "AscNullsFirst" }],
          first: pageSize,
          ...(after === undefined ? {} : { after }),
        });
        const list = data[CHANGE_LISTS[kind].root] as {
          edges?: { cursor?: unknown; node?: unknown }[];
          pageInfo?: { hasNextPage?: unknown };
        } | null;
        const edges = (list?.edges ?? []).flatMap((edge, order) => {
          const node = edge?.node as ChangeRow["node"] | undefined;
          return typeof edge?.cursor === "string" &&
            typeof node?.id === "string" &&
            typeof node.updatedAt === "string" &&
            !Number.isNaN(Date.parse(node.updatedAt))
            ? [{ kind, cursor: edge.cursor, node, order }]
            : [];
        });
        rows.push(...edges);
        read.set(kind, {
          more: list?.pageInfo?.hasNextPage === true,
          count: edges.length,
          lastAt: edges.length === 0 ? Number.POSITIVE_INFINITY : Date.parse((edges.at(-1) as ChangeRow).node.updatedAt),
        });
      }
      // A kind with more to read holds back everything after its last record read, so the pass
      // comes out in one order across kinds and pages.
      const bound = Math.min(
        ...[...read.values()].filter((kind) => kind.more).map((kind) => kind.lastAt),
      );
      rows.sort(
        (a, b) =>
          Date.parse(a.node.updatedAt) - Date.parse(b.node.updatedAt) ||
          CHANGE_KINDS.indexOf(a.kind) - CHANGE_KINDS.indexOf(b.kind) ||
          a.order - b.order,
      );
      const emitted: ChangeRow[] = [];
      for (const row of rows) {
        if (emitted.length >= pageSize || Date.parse(row.node.updatedAt) > bound) break;
        emitted.push(row);
      }
      const after = { ...pass.after };
      const done = [...pass.done];
      let mark = pass.mark;
      for (const kind of CHANGE_KINDS) {
        const mine = emitted.filter((row) => row.kind === kind);
        const last = mine.at(-1);
        if (last) after[kind] = last.cursor;
        const info = read.get(kind);
        if (info && !info.more && mine.length === info.count && !done.includes(kind)) done.push(kind);
      }
      for (const row of emitted) mark = later(mark, row.node.updatedAt);
      const more = CHANGE_KINDS.some((kind) => !done.includes(kind));
      const labels =
        emitted.some((row) => row.kind === "deal") ? await stageLabels(ctx) : new Map<string, string>();
      const changes: CrmChange[] = emitted.map((row) => changeOf(ctx, row, labels));
      const next: ChangeState = more
        ? { v: 1, watermark: state.watermark, pass: { since: pass.since, mark, after, done } }
        : { v: 1, watermark: mark, pass: null };
      return { changes, cursor: encodeCursor(next), more };
    },
  };
}

/** A record `changes` read, as the mirror takes it. */
function changeOf(
  ctx: CrmContext,
  row: ChangeRow,
  labels: ReadonlyMap<string, string>,
): CrmChange {
  const { node } = row;
  const ref = externalRef(ctx, row.kind, node.id);
  switch (row.kind) {
    case "company":
      return { ref, kind: "changed", name: textOrNull(node.name), values: {}, at: node.updatedAt };
    case "contact":
      return {
        ref,
        kind: "changed",
        name: personNameOf(node.name),
        values: {
          title: textOrNull(node.jobTitle),
          email: emailOf(node.emails),
          phone: phoneOf(node.phones),
        },
        at: node.updatedAt,
      };
    case "deal":
      return {
        ref,
        kind: "changed",
        name: textOrNull(node.name),
        values: {
          stage: valueOf("deal", "stage", node, labels),
          amount: amountOf(node.amount),
          closeDate: dayOf(node.closeDate),
        },
        at: node.updatedAt,
      };
  }
}

/** Twenty's adapter in its default mode. */
export const TWENTY_ADAPTER: CrmAdapter = twentyAdapter();
