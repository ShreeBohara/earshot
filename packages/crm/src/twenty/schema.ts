// Twenty's shape, as the adapter uses it (Phase 6 spec §4.3's Twenty column, §4.4, §4.6; docs/adr/0042),
// read against Twenty v2.63.0 in Docker: its objects and their REST names, the custom field a
// write's marker lives in, how records link, its page and batch sizes, and the capabilities each
// idempotency mode gives. Pure: the edge Worker imports it.
import type { CrmObject } from "@earshot/core";
import type { Capabilities, CrmAssociationType } from "../adapter";

/** The custom text field a write's marker lives in (`readback` mode), made at connect (`ensureTwentyMarkerFields`). */
export const TWENTY_MARKER_FIELD = "earshotWriteId";

/**
 * How a write is kept to one in Twenty: a record id the client chose from the marker, which a
 * retry's create collides with (`client_id`), or the marker in `earshotWriteId`, read back by a
 * filtered list before a create (`readback`). Twenty v2.63.0's creates take a client's `id`, so
 * `client_id` is the default (ADR-0042); both stay implemented and selectable.
 */
export type TwentyIdempotency = "client_id" | "readback";

/** The mode the adapter uses unless a connection says otherwise: what the first live run settled. */
export const TWENTY_DEFAULT_IDEMPOTENCY: TwentyIdempotency = "client_id";

/** The most records Twenty answers in one page of a list (larger `limit`s are cut to it). */
export const TWENTY_MAX_PAGE = 200;
/** Twenty's documented batch size for its batch endpoints (the adapter sends none). */
export const TWENTY_MAX_BATCH = 60;
/** A page of `changes`, per kind, unless an adapter's options say otherwise: Twenty's default page. */
export const TWENTY_CHANGES_PAGE = 60;
/** How far back each new pass of `changes` reads before its watermark (target). */
export const TWENTY_CHANGES_OVERLAP_MS = 60_000;

/** The kinds of record Twenty holds that the adapter writes. */
export type TwentyObject = Extract<CrmObject, "company" | "contact" | "deal" | "note" | "task">;

/** Each object's names in Twenty's API: its REST path (plural), and its singular. */
export const TWENTY_NAMES: Readonly<Record<TwentyObject, { plural: string; singular: string }>> =
  {
    company: { plural: "companies", singular: "company" },
    contact: { plural: "people", singular: "person" },
    deal: { plural: "opportunities", singular: "opportunity" },
    note: { plural: "notes", singular: "note" },
    task: { plural: "tasks", singular: "task" },
  };

/** Whether Twenty holds an object the adapter writes (it has no meetings: a meeting is a note). */
export function isTwentyObject(object: CrmObject): object is TwentyObject {
  return object in TWENTY_NAMES;
}

/** The junction record that links an activity to a record: a note target or a task target. */
export const TWENTY_TARGETS: Readonly<
  Record<"note" | "task", { plural: string; singular: string; parent: string }>
> = {
  note: { plural: "noteTargets", singular: "noteTarget", parent: "noteId" },
  task: { plural: "taskTargets", singular: "taskTarget", parent: "taskId" },
};

/** A target's field for each kind of record it points at (Twenty's morph relation, v2.63.0). */
export const TWENTY_TARGET_FIELDS = {
  company: "targetCompanyId",
  contact: "targetPersonId",
  deal: "targetOpportunityId",
} as const satisfies Readonly<Record<"company" | "contact" | "deal", string>>;

/** The link a person or an opportunity holds to its company: a field on the record itself. */
export const TWENTY_COMPANY_LINK = "companyId";

/**
 * Every pair the plans link, with Twenty's name for the link: a person's or an opportunity's
 * `companyId`, and a note's or a task's target field.
 */
export const TWENTY_ASSOCIATIONS: readonly CrmAssociationType[] = [
  { from: "contact", to: "company", type: TWENTY_COMPANY_LINK },
  { from: "deal", to: "company", type: TWENTY_COMPANY_LINK },
  ...(["note", "task"] as const).flatMap((from) =>
    (["company", "contact", "deal"] as const).map((to) => ({
      from,
      to,
      type: TWENTY_TARGET_FIELDS[to],
    })),
  ),
];

/**
 * What Twenty can do: companies, people, opportunities, notes, and tasks; no meetings (a meeting
 * is a note, §4.3); links made after the record (a person's company by an update, an activity's
 * record by a target of its own); polling by `updatedAt`; no webhooks until WP12; tasks assigned
 * to workspace members; and writes carrying the API key's name.
 */
export function twentyCapabilities(idempotency: TwentyIdempotency): Capabilities {
  return {
    objects: { company: true, contact: true, deal: true, note: true, task: true, meeting: false },
    idempotency: { records: idempotency, activities: idempotency },
    associations: "separate",
    changes: "modified_since",
    webhooks: false,
    owners: true,
    attribution: "key",
  };
}
