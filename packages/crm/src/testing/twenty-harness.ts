// The conformance suite's harness for Twenty (Phase 6 spec §4.2, G3a; docs/adr/0042), over Twenty's
// own API, so the same harness drives the fake (`fakeTwenty().harness()`) and a live Twenty in
// Docker (`liveTwentyHarness`): it makes fixtures as a CRM user would, reads records back raw (in
// the form the adapter sends: a phone as E.164), edits and deletes behind the adapter's back, and
// cleans up what it made and found. It makes the marker field before a run, so `readback` mode
// finds what it writes. Worker-safe: fetch only.
import type { CrmObject, ExternalRef, FieldValue } from "@earshot/core";
import type { CrmContext, CrmValue } from "../adapter";
import { CrmError } from "../errors";
import { hasActivityLine } from "../plan/line";
import {
  externalRef,
  filterValue,
  listPath,
  metadataOf,
  ok,
  recordOf,
  recordsOf,
  send,
  stagesOf,
  type TwentyRecord,
} from "../twenty/api";
import { twentyErrorOf } from "../twenty/errors";
import {
  isTwentyObject,
  TWENTY_MARKER_FIELD,
  TWENTY_NAMES,
  TWENTY_TARGET_FIELDS,
  TWENTY_TARGETS,
  type TwentyObject,
} from "../twenty/schema";
import { ensureTwentyMarkerFields } from "../twenty/setup";
import {
  amountOf,
  dayOf,
  emailOf,
  phoneOf,
  textOrNull,
  twentyAmount,
  twentyCloseDate,
  twentyRecordId,
} from "../twenty/values";
import type {
  ConformanceHarness,
  Fixture,
  FixtureEdit,
  HarnessAnswer,
  Made,
  MirrorValues,
  RawRecord,
} from "./harness";

export interface TwentyHarnessOptions {
  /** The context the adapter's calls go through, which adds the credential. */
  readonly context: () => CrmContext;
  /** The credential that context adds. */
  readonly secret: string;
  /** A context whose credential Twenty refuses. */
  readonly refusedContext?: () => CrmContext;
  /** Makes the next answer this one (the fake only: a live Twenty can't be made to). */
  readonly respond?: (answer: HarnessAnswer) => void;
  /** Whether teardown deletes what the run made and found (default true). */
  readonly cleanup?: boolean;
}

/** A record's values as the mirror holds them: a stage by its label, an amount in dollars. */
function mirrorValuesOf(
  object: CrmObject,
  record: TwentyRecord,
  labels: ReadonlyMap<string, string>,
): MirrorValues {
  switch (object) {
    case "deal":
      return {
        stage: typeof record.stage === "string" ? (labels.get(record.stage) ?? record.stage) : null,
        amount: amountOf(record.amount),
        closeDate: dayOf(record.closeDate),
      };
    case "contact":
      return {
        title: textOrNull(record.jobTitle),
        email: emailOf(record.emails),
        phone: phoneOf(record.phones),
      };
    default:
      return {};
  }
}

/**
 * A record's properties as the adapter sends them: Twenty's own, with a phone's parts joined
 * into the E.164 number the adapter sent (Twenty answers its calling code and digits apart).
 */
function rawProperties(record: TwentyRecord): Record<string, CrmValue> {
  const { id: _id, ...rest } = record;
  const properties = structuredClone(rest) as Record<string, CrmValue>;
  const phones = record.phones as Record<string, CrmValue> | undefined;
  if (phones !== undefined && phones !== null && typeof phones === "object") {
    properties.phones = { ...phones, primaryPhoneNumber: phoneOf(phones) ?? "" };
  }
  return properties;
}

/** Twenty's field and value for a fixture edit, by object. */
function editOf(object: CrmObject, edit: FixtureEdit): Record<string, CrmValue> {
  const value = edit.value;
  switch (edit.field) {
    case "name":
      return object === "contact"
        ? { name: { firstName: String(value ?? ""), lastName: "" } }
        : { name: String(value ?? "") };
    case "stage":
      return { stage: value as string };
    case "amount":
      return { amount: typeof value === "number" ? twentyAmount(value) : { amountMicros: null, currencyCode: null } };
    case "closeDate":
      return { closeDate: typeof value === "string" ? twentyCloseDate(value) : null };
    case "title":
      return { jobTitle: String(value ?? "") };
    case "email":
      return { emails: { primaryEmail: String(value ?? "") } };
    case "phone":
      return { phones: { primaryPhoneNumber: String(value ?? "") } };
  }
}

/** A harness over Twenty's API: the fake's, or a live Twenty's. */
export function twentyHarness(options: TwentyHarnessOptions): ConformanceHarness {
  const context = options.context;
  const made: ExternalRef[] = [];
  let labels = new Map<string, string>();

  const fail = (what: string, status: number): never => {
    throw new Error(`the harness couldn't ${what}: Twenty answered ${status}`);
  };

  async function readRecord(ref: ExternalRef): Promise<TwentyRecord | null> {
    if (!isTwentyObject(ref.object)) return null;
    const answer = await send(
      { method: "GET", path: `/rest/${TWENTY_NAMES[ref.object].plural}/${encodeURIComponent(ref.id)}` },
      context(),
      "read",
    );
    if (answer.status === 404) return null;
    if (!ok(answer)) return fail(`read a ${ref.object}`, answer.status);
    return recordOf(answer.body);
  }

  async function list(plural: string, filter: string): Promise<TwentyRecord[]> {
    const answer = await send({ method: "GET", path: listPath(plural, filter, 50) }, context(), "read");
    // A filter on a field the workspace hasn't made answers 400: nothing holds it.
    if (answer.status === 400) return [];
    if (!ok(answer)) return fail(`list ${plural}`, answer.status);
    return recordsOf(answer.body);
  }

  async function create(object: TwentyObject, body: Record<string, CrmValue>): Promise<TwentyRecord> {
    const answer = await send(
      { method: "POST", path: `/rest/${TWENTY_NAMES[object].plural}`, body },
      context(),
      "write",
    );
    if (!ok(answer)) throw twentyErrorOf(answer, object);
    const record = recordOf(answer.body);
    made.push(externalRef(context(), object, record.id));
    return record;
  }

  return {
    async setup() {
      const ctx = context();
      await ensureTwentyMarkerFields(ctx);
      labels = new Map(stagesOf(await metadataOf(ctx)).map((stage) => [stage.value, stage.label]));
    },
    async teardown() {
      if (options.cleanup === false) return;
      // Activities first, then the records they point at; anything already gone is skipped.
      const order: CrmObject[] = ["note", "task", "deal", "contact", "company"];
      const seen = new Set<string>();
      for (const object of order) {
        for (const ref of made.filter((item) => item.object === object)) {
          if (!isTwentyObject(ref.object) || seen.has(`${ref.object}:${ref.id}`)) continue;
          seen.add(`${ref.object}:${ref.id}`);
          await send(
            { method: "DELETE", path: `/rest/${TWENTY_NAMES[ref.object].plural}/${encodeURIComponent(ref.id)}` },
            context(),
            "write",
          ).catch(() => undefined);
        }
      }
      made.length = 0;
    },
    context,
    secret: options.secret,
    ...(options.refusedContext ? { refusedContext: options.refusedContext } : {}),
    stageForm: "label",
    async make(fixture: Fixture): Promise<Made> {
      let record: TwentyRecord;
      switch (fixture.object) {
        case "company":
          record = await create("company", { name: fixture.name });
          break;
        case "contact": {
          const [first, ...rest] = fixture.name.split(" ");
          record = await create("contact", {
            name: { firstName: first ?? fixture.name, lastName: rest.join(" ") },
            jobTitle: fixture.title,
            emails: { primaryEmail: fixture.email },
            phones: { primaryPhoneNumber: fixture.phone },
            ...(fixture.company ? { companyId: fixture.company.id } : {}),
          });
          break;
        }
        case "deal":
          record = await create("deal", {
            name: fixture.name,
            stage: fixture.stage.stageId,
            amount: twentyAmount(fixture.amount),
            closeDate: twentyCloseDate(fixture.closeDate),
            ...(fixture.company ? { companyId: fixture.company.id } : {}),
          });
          break;
      }
      return {
        ref: externalRef(context(), fixture.object, record.id),
        seen: mirrorValuesOf(fixture.object, record, labels),
      };
    },
    async read(ref): Promise<RawRecord | null> {
      const record = await readRecord(ref);
      return record === null ? null : { ref: externalRef(context(), ref.object as TwentyObject, record.id), properties: rawProperties(record) };
    },
    async find(object, marker): Promise<RawRecord[]> {
      if (!isTwentyObject(object)) return [];
      const { plural } = TWENTY_NAMES[object];
      const found = new Map<string, TwentyRecord>();
      // By the id `client_id` mode gives it.
      const byId = await readRecord({ object, id: twentyRecordId(marker), url: null });
      if (byId !== null) found.set(byId.id, byId);
      // By the marker field `readback` mode fills.
      for (const record of await list(plural, `${TWENTY_MARKER_FIELD}[eq]:${filterValue(marker)}`)) {
        found.set(record.id, record);
      }
      // By an activity's line, wherever it landed.
      if (object === "note" || object === "task") {
        for (const record of await list(plural, `bodyV2.markdown[like]:${filterValue(`%ref ${marker}%`)}`)) {
          const markdown = (record.bodyV2 as { markdown?: unknown } | null)?.markdown;
          if (typeof markdown === "string" && hasActivityLine(markdown, marker)) found.set(record.id, record);
        }
      }
      const refs = [...found.values()].map((record) => externalRef(context(), object, record.id));
      made.push(...refs);
      return [...found.values()].map((record) => ({
        ref: externalRef(context(), object, record.id),
        properties: rawProperties(record),
      }));
    },
    async associations(ref): Promise<ExternalRef[]> {
      if (ref.object === "contact" || ref.object === "deal") {
        const record = await readRecord(ref);
        const company = record?.companyId;
        return typeof company === "string" ? [externalRef(context(), "company", company)] : [];
      }
      if (ref.object !== "note" && ref.object !== "task") return [];
      const target = TWENTY_TARGETS[ref.object];
      const links = await list(target.plural, `${target.parent}[eq]:${filterValue(ref.id)}`);
      return links.flatMap((link) =>
        (Object.entries(TWENTY_TARGET_FIELDS) as ["company" | "contact" | "deal", string][]).flatMap(
          ([object, field]) =>
            typeof link[field] === "string" ? [externalRef(context(), object, link[field] as string)] : [],
        ),
      );
    },
    async edit(ref, edit): Promise<MirrorValues> {
      if (!isTwentyObject(ref.object)) throw new Error(`the harness can't edit a ${ref.object}`);
      const answer = await send(
        {
          method: "PATCH",
          path: `/rest/${TWENTY_NAMES[ref.object].plural}/${encodeURIComponent(ref.id)}`,
          body: editOf(ref.object, edit),
        },
        context(),
        "write",
      );
      if (!ok(answer)) throw twentyErrorOf(answer, ref.object);
      return mirrorValuesOf(ref.object, recordOf(answer.body), labels);
    },
    async remove(ref) {
      if (!isTwentyObject(ref.object)) return;
      const answer = await send(
        { method: "DELETE", path: `/rest/${TWENTY_NAMES[ref.object].plural}/${encodeURIComponent(ref.id)}` },
        context(),
        "write",
      );
      if (!ok(answer) && answer.status !== 404) fail(`delete a ${ref.object}`, answer.status);
    },
    ...(options.respond ? { respond: options.respond } : {}),
    refusedValue: { field: "email", value: "not an email" },
  };
}

/** Twenty's credential, added to each request, through the connection's limiter if it has one. */
export interface LiveTwentyOptions {
  /** Where Twenty is: `EARSHOT_TWENTY_URL`, `http://localhost:3000` in the `crm` job. */
  readonly url: string;
  /** Its API key: `EARSHOT_TWENTY_KEY`, from the bootstrap. Never logged. */
  readonly key: string;
  /** Waits before each call, as `ConnectionDO`'s limiter would (the live tests' own pace). */
  readonly pace?: (cost: "read" | "write" | "search") => Promise<void>;
}

/** A context for a live Twenty: its URL, and its key in each request's `Authorization`. */
export function liveTwentyContext(options: LiveTwentyOptions, key = options.key): CrmContext {
  return {
    connection: { id: null, accountId: "twenty-live", apiBase: options.url },
    async fetch(request, cost) {
      await options.pace?.(cost.kind);
      const headers = new Headers(request.headers);
      headers.set("authorization", `Bearer ${key}`);
      return fetch(new Request(request, { headers }));
    },
  };
}

/**
 * A harness for a live Twenty: fixtures through its API, raw reads, edits and deletes, a refused
 * key (the real key with its signature changed, built at runtime), and cleanup. It can't make
 * Twenty answer 429 or quote the key back on demand: the live suite says so (`cannot`).
 */
export function liveTwentyHarness(options: LiveTwentyOptions): ConformanceHarness {
  const refused = `${options.key.slice(0, -4)}${options.key.endsWith("AAAA") ? "BBBB" : "AAAA"}`;
  return twentyHarness({
    context: () => liveTwentyContext(options),
    secret: options.key,
    refusedContext: () => liveTwentyContext(options, refused),
  });
}

/** A field's value in a live Twenty record, for the end-to-end checks. */
export function twentyField(record: TwentyRecord, field: string): FieldValue {
  return (record[field] ?? null) as FieldValue;
}

/** Reads a record from a Twenty, by ref; null when it's gone. Throws `CrmError` on a refusal. */
export async function readTwentyRecord(ctx: CrmContext, ref: ExternalRef): Promise<TwentyRecord | null> {
  if (!isTwentyObject(ref.object)) return null;
  const answer = await send(
    { method: "GET", path: `/rest/${TWENTY_NAMES[ref.object].plural}/${encodeURIComponent(ref.id)}` },
    ctx,
    "read",
  );
  if (answer.status === 404) return null;
  if (!ok(answer)) throw twentyErrorOf(answer, ref.object);
  return recordOf(answer.body);
}

export { CrmError };
