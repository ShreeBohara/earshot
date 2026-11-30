// Calls to Twenty's API (docs/adr/0042): REST under `/rest/` for records, GraphQL at `/graphql`
// for lists with a cursor per record, and its metadata API (GraphQL at `/metadata`, REST under
// `/rest/metadata/`) for the workspace, objects, fields, and stages. Every call goes through the
// connection's `fetch`, which adds the credential; nothing here holds one. Pure: the edge Worker
// imports it.
import type { CrmObject, ExternalRef } from "@earshot/core";
import type { CallCost, CrmContext } from "../adapter";
import { CrmError, networkError } from "../errors";
import { type RequestSpec, requestOf } from "../render";
import { TWENTY_CRM_NAME, type TwentyAnswer, twentyGraphqlError } from "./errors";
import { TWENTY_NAMES, type TwentyObject } from "./schema";

/** A UUID, as Twenty's ids are: an id that isn't one names no record. */
export const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Sends one request through the connection, reading its whole answer; a lost one is `transient`. */
export async function send(
  spec: RequestSpec,
  ctx: CrmContext,
  kind: CallCost["kind"],
): Promise<TwentyAnswer> {
  let response: Response;
  try {
    response = await ctx.fetch(requestOf(spec, ctx), { kind });
  } catch (cause) {
    if (cause instanceof CrmError) throw cause;
    throw networkError(cause, { crm: TWENTY_CRM_NAME });
  }
  let body: unknown = null;
  try {
    const text = await response.text();
    body = text === "" ? null : JSON.parse(text);
  } catch (cause) {
    throw networkError(cause, { crm: TWENTY_CRM_NAME });
  }
  return { status: response.status, headers: response.headers, body };
}

/** Whether an answer is a success. */
export function ok(answer: TwentyAnswer): boolean {
  return answer.status >= 200 && answer.status < 300;
}

/** A GraphQL request's spec: a POST of the query and its variables. */
export function graphqlSpec(
  endpoint: "/graphql" | "/metadata",
  query: string,
  variables: Readonly<Record<string, unknown>> = {},
): RequestSpec {
  return {
    method: "POST",
    path: endpoint,
    body: { query, variables } as unknown as RequestSpec["body"],
  };
}

/** Sends a GraphQL query and answers its `data`, or throws the `CrmError` its errors map to. */
export async function graphql(
  ctx: CrmContext,
  endpoint: "/graphql" | "/metadata",
  query: string,
  variables: Readonly<Record<string, unknown>> = {},
): Promise<Record<string, unknown>> {
  const answer = await send(graphqlSpec(endpoint, query, variables), ctx, "read");
  const error = twentyGraphqlError(answer);
  if (error !== null) throw error;
  const data = (answer.body as { data?: unknown } | null)?.data;
  if (typeof data !== "object" || data === null) {
    throw new CrmError("unknown", `${TWENTY_CRM_NAME} answered without data`, {
      status: answer.status,
    });
  }
  return data as Record<string, unknown>;
}

/** A REST answer's one record, or its list: Twenty wraps either under one key of `data`. */
export function dataOf(body: unknown): unknown {
  const data = (body as { data?: unknown } | null)?.data;
  if (typeof data !== "object" || data === null) return null;
  const [first] = Object.values(data as Record<string, unknown>);
  return first ?? null;
}

/** A record as Twenty answers it: its id and its fields. */
export interface TwentyRecord {
  readonly id: string;
  readonly [field: string]: unknown;
}

/** The one record a REST answer holds; a `CrmError` when it holds none. */
export function recordOf(body: unknown): TwentyRecord {
  const record = dataOf(body) as TwentyRecord | null;
  if (record === null || typeof record !== "object" || typeof record.id !== "string") {
    throw new CrmError("unknown", `${TWENTY_CRM_NAME} answered without a record`);
  }
  return record;
}

/** The records a REST list answer holds. */
export function recordsOf(body: unknown): TwentyRecord[] {
  const list = dataOf(body);
  return Array.isArray(list)
    ? list.filter(
        (item): item is TwentyRecord =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as TwentyRecord).id === "string",
      )
    : [];
}

/** A record's link in Twenty's app: `/object/<singular>/<id>` on the connection's host. */
export function recordUrl(
  ctx: Pick<CrmContext, "connection">,
  object: TwentyObject,
  id: string,
): string {
  let base = ctx.connection.apiBase;
  while (base.endsWith("/")) base = base.slice(0, -1);
  return `${base}/object/${TWENTY_NAMES[object].singular}/${encodeURIComponent(id)}`;
}

/** A Twenty record as an `ExternalRef`. */
export function externalRef(
  ctx: Pick<CrmContext, "connection">,
  object: TwentyObject,
  id: string,
): ExternalRef {
  return { object, id, url: recordUrl(ctx, object, id) };
}

/** A REST filter's value, quoted as Twenty reads it. */
export function filterValue(value: string): string {
  return `"${value}"`;
}

/** A REST list's path: an object's records under a filter, a page at most `limit` long. */
export function listPath(plural: string, filter: string, limit: number): string {
  return `/rest/${plural}?filter=${encodeURIComponent(filter)}&limit=${limit}`;
}

/** An object's field, as the metadata API lists it. */
export interface TwentyField {
  readonly name: string;
  readonly type: string | null;
  readonly options: readonly {
    readonly value: string;
    readonly label: string;
    readonly position: number;
  }[];
}

/** An object, as the metadata API lists it. */
export interface TwentyObjectMetadata {
  readonly id: string;
  readonly nameSingular: string;
  readonly fields: readonly TwentyField[];
}

/** The workspace's objects with their fields: one query of the metadata API. */
export const METADATA_QUERY = `query EarshotMetadata {
  objects(paging: { first: 200 }) {
    edges { node { id nameSingular fields(paging: { first: 400 }) { edges { node { name type options } } } } }
  }
}`;

/** Reads the workspace's objects and fields through the metadata API. */
export async function metadataOf(ctx: CrmContext): Promise<TwentyObjectMetadata[]> {
  const data = await graphql(ctx, "/metadata", METADATA_QUERY);
  return parseMetadata(data);
}

/** The objects and fields a metadata answer's `data` holds; tolerant of what it leaves out. */
export function parseMetadata(data: Record<string, unknown>): TwentyObjectMetadata[] {
  const edges = ((data.objects as { edges?: unknown } | null)?.edges ?? []) as unknown[];
  const out: TwentyObjectMetadata[] = [];
  for (const edge of Array.isArray(edges) ? edges : []) {
    const node = (edge as { node?: Record<string, unknown> } | null)?.node;
    if (typeof node?.id !== "string" || typeof node.nameSingular !== "string") continue;
    const fieldEdges = ((node.fields as { edges?: unknown } | null)?.edges ?? []) as unknown[];
    const fields: TwentyField[] = [];
    for (const fieldEdge of Array.isArray(fieldEdges) ? fieldEdges : []) {
      const field = (fieldEdge as { node?: Record<string, unknown> } | null)?.node;
      if (typeof field?.name !== "string") continue;
      const options = Array.isArray(field.options)
        ? (field.options as unknown[]).flatMap((option, index) => {
            const item = option as { value?: unknown; label?: unknown; position?: unknown } | null;
            return typeof item?.value === "string" && typeof item.label === "string"
              ? [
                  {
                    value: item.value,
                    label: item.label,
                    position: typeof item.position === "number" ? item.position : index,
                  },
                ]
              : [];
          })
        : [];
      fields.push({
        name: field.name,
        type: typeof field.type === "string" ? field.type : null,
        options,
      });
    }
    out.push({ id: node.id, nameSingular: node.nameSingular, fields });
  }
  return out;
}

/** The metadata of the object an Earshot object is in Twenty, if the workspace has it. */
export function objectMetadata(
  metadata: readonly TwentyObjectMetadata[],
  object: CrmObject,
): TwentyObjectMetadata | undefined {
  if (!(object in TWENTY_NAMES)) return undefined;
  const singular = TWENTY_NAMES[object as TwentyObject].singular;
  return metadata.find((item) => item.nameSingular === singular);
}

/** The opportunity stages, in their order: value, label. */
export function stagesOf(
  metadata: readonly TwentyObjectMetadata[],
): readonly { readonly value: string; readonly label: string }[] {
  const stage = objectMetadata(metadata, "deal")?.fields.find((field) => field.name === "stage");
  return [...(stage?.options ?? [])].sort((a, b) => a.position - b.position);
}
