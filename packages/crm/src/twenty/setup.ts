// What connecting Twenty sets up (Phase 6 spec §4.4; docs/adr/0042): the `earshotWriteId` text field
// that `readback` mode keeps a write's marker in, on companies, people, opportunities, notes, and
// tasks, made through the metadata API (`POST /rest/metadata/fields`) where it's missing. WP5's
// connect calls it; the conformance harness calls it before a run. `client_id` mode needs no field,
// but having it does no harm. Pure: the edge Worker imports it.
import type { CrmContext } from "../adapter";
import { metadataOf, objectMetadata, ok, send } from "./api";
import { messagesOf, twentyErrorOf } from "./errors";
import { TWENTY_MARKER_FIELD, TWENTY_NAMES, type TwentyObject } from "./schema";

/** Which objects had the marker field, and which got it now. */
export interface MarkerFields {
  readonly made: readonly TwentyObject[];
  readonly had: readonly TwentyObject[];
}

/**
 * Makes the marker field on each object the adapter writes that lacks it. A field another caller
 * made meanwhile (Twenty answers that its name is taken) counts as had. Throws `CrmError` on any
 * other refusal (a key without the metadata permission is `forbidden`).
 */
export async function ensureTwentyMarkerFields(ctx: CrmContext): Promise<MarkerFields> {
  const metadata = await metadataOf(ctx);
  const made: TwentyObject[] = [];
  const had: TwentyObject[] = [];
  for (const object of Object.keys(TWENTY_NAMES) as TwentyObject[]) {
    const item = objectMetadata(metadata, object);
    if (item === undefined) continue;
    if (item.fields.some((field) => field.name === TWENTY_MARKER_FIELD)) {
      had.push(object);
      continue;
    }
    const answer = await send(
      {
        method: "POST",
        path: "/rest/metadata/fields",
        body: {
          objectMetadataId: item.id,
          type: "TEXT",
          name: TWENTY_MARKER_FIELD,
          label: "Earshot write id",
          description: "Set by Earshot: the marker that keeps a sync's write to one.",
          isNullable: true,
        },
      },
      ctx,
      "write",
    );
    if (ok(answer)) {
      made.push(object);
    } else if (
      answer.status === 400 &&
      messagesOf(answer.body).some((message) => /not available|already used/i.test(message))
    ) {
      had.push(object);
    } else if (answer.status === 400 && JSON.stringify(answer.body).includes("NOT_AVAILABLE")) {
      had.push(object);
    } else {
      throw twentyErrorOf(answer, null);
    }
  }
  return { made, had };
}
