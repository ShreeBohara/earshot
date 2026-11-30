// A Twenty fake (Phase 6 spec §4.2's fakes, WP4; docs/adr/0042): a `fetch` handler for the subset of
// Twenty v2.63.0's API the adapter and its harness use, with the shapes and errors Twenty answered
// in Docker, and MemoryCrm's faults (./faults.ts). It defaults to the cautious reading of every
// check (§4.2): creates don't take a client-chosen `id` (Twenty's do; `clientIds: true` says so),
// so the marker lives in the `earshotWriteId` field, which the metadata API makes and a filtered
// list reads back. Worker-safe: no Node APIs and no Vitest; no Worker's own code imports it.
//
// | Request | Does |
// |---|---|
// | `GET /rest/<plural>?filter=&order_by=&limit=&starting_after=` | a list: Twenty's filter syntax (`field[op]:value`, `and(…)`, `or(…)`), pages of 60 by default and 200 at most, a cursor |
// | `GET`, `PATCH`, `DELETE /rest/<plural>/<id>` | a record; a delete hides it |
// | `POST /rest/<plural>`, `POST /rest/batch/<plural>` | a create (a client's `id` with `clientIds`), or up to 60 |
// | `POST /rest/metadata/fields` | a custom text field |
// | `POST /metadata` | `currentWorkspace`, and `objects` with their fields and stages |
// | `POST /graphql` | lists of companies, people, and opportunities by `updatedAt`, a cursor per record |
//
// Errors are Twenty's: 400 `BadRequestException` naming a field, a taken unique value ("A
// duplicate entry was detected"), or a missing linked record (a foreign key); 400
// `INVALID_PHONE_NUMBER`; 400 `INVALID_QUERY_INPUT` for an id Twenty can't take (UUID versions 6
// to 8); 401 `UNAUTHENTICATED`; 403 `FORBIDDEN_EXCEPTION`; 404 `NotFoundException`; 429
// `RATE_LIMITED` with `Retry-After` (GraphQL's, with status 200 and `extensions`).
import type { CrmContext, CrmValue } from "../adapter";
import { type FaultPlan, type FaultPoint, faultSchedule } from "./faults";
import type { ConformanceHarness, HarnessAnswer } from "./harness";
import { twentyHarness } from "./twenty-harness";

/** Where the fake's API lives. Nothing resolves it: only the fake's own `fetch` answers it. */
export const FAKE_TWENTY_API = "https://twenty.fake.test";

/** A workspace member, as the fake seeds them. */
export interface FakeTwentyMember {
  readonly id: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
}

/** The opportunity stages a fresh v2.63.0 workspace has. */
export const FAKE_TWENTY_STAGES: readonly { readonly value: string; readonly label: string }[] = [
  { value: "NEW", label: "New" },
  { value: "SCREENING", label: "Screening" },
  { value: "MEETING", label: "Meeting" },
  { value: "PROPOSAL", label: "Proposal" },
  { value: "CUSTOMER", label: "Customer" },
];

/** The member the fake seeds: the workspace's first user. */
export const FAKE_TWENTY_MEMBER: FakeTwentyMember = {
  id: "1e0ce482-cb56-4dc1-b284-64b0a9aaf259",
  firstName: "Riley",
  lastName: "Rep",
  email: "rep@twenty.fake.test",
};

export interface FakeTwentyOptions {
  /** Whether creates take a client's `id` (Twenty v2.63.0's do); false by default, the cautious reading. */
  readonly clientIds?: boolean;
  /** The credential it takes; one made at runtime by default. */
  readonly token?: string;
  /** Faults by seed at three points (./faults.ts). */
  readonly faults?: FaultPlan | null;
  /** At most `limit` requests in each window of `windowMs` on its clock; past it, 429. */
  readonly rateLimit?: { readonly limit: number; readonly windowMs: number } | null;
  readonly members?: readonly FakeTwentyMember[];
  readonly stages?: readonly { readonly value: string; readonly label: string }[];
  /** Where its clock starts; it moves 1 ms with each change, and when `advance` moves it. */
  readonly start?: string;
}

type Plural =
  | "companies"
  | "people"
  | "opportunities"
  | "notes"
  | "tasks"
  | "noteTargets"
  | "taskTargets"
  | "workspaceMembers";

type Kind =
  | "text"
  | "fullName"
  | "emails"
  | "phones"
  | "select"
  | "currency"
  | "dateTime"
  | "richText"
  | { readonly fk: Plural };

/** Each object: its singular, its fields and their kinds, and the defaults a create fills in. */
interface ObjectSpec {
  readonly singular: string;
  readonly fields: Readonly<Record<string, Kind>>;
  readonly defaults: Readonly<Record<string, unknown>>;
  /** The ids the metadata API names it by. */
  readonly metadataId: string;
}

const EMPTY_EMAILS = { primaryEmail: "", additionalEmails: [] };
const EMPTY_PHONES = {
  primaryPhoneNumber: "",
  primaryPhoneCountryCode: "",
  primaryPhoneCallingCode: "",
  additionalPhones: [],
};

const OBJECTS: Readonly<Record<Plural, ObjectSpec>> = {
  companies: {
    singular: "company",
    fields: { name: "text" },
    defaults: { name: "" },
    metadataId: "6a000000-0000-4000-8000-000000000001",
  },
  people: {
    singular: "person",
    fields: {
      name: "fullName",
      emails: "emails",
      phones: "phones",
      jobTitle: "text",
      companyId: { fk: "companies" },
    },
    defaults: {
      name: { firstName: "", lastName: "" },
      emails: EMPTY_EMAILS,
      phones: EMPTY_PHONES,
      jobTitle: "",
      companyId: null,
    },
    metadataId: "6a000000-0000-4000-8000-000000000002",
  },
  opportunities: {
    singular: "opportunity",
    fields: {
      name: "text",
      stage: "select",
      amount: "currency",
      closeDate: "dateTime",
      companyId: { fk: "companies" },
    },
    defaults: {
      name: "",
      stage: "NEW",
      amount: { amountMicros: null, currencyCode: null },
      closeDate: null,
      companyId: null,
    },
    metadataId: "6a000000-0000-4000-8000-000000000003",
  },
  notes: {
    singular: "note",
    fields: { title: "text", bodyV2: "richText" },
    defaults: { title: "", bodyV2: { blocknote: null, markdown: "" } },
    metadataId: "6a000000-0000-4000-8000-000000000004",
  },
  tasks: {
    singular: "task",
    fields: {
      title: "text",
      bodyV2: "richText",
      dueAt: "dateTime",
      status: "select",
      assigneeId: { fk: "workspaceMembers" },
    },
    defaults: { title: "", bodyV2: { blocknote: null, markdown: "" }, dueAt: null, status: "TODO", assigneeId: null },
    metadataId: "6a000000-0000-4000-8000-000000000005",
  },
  noteTargets: {
    singular: "noteTarget",
    fields: {
      noteId: { fk: "notes" },
      targetCompanyId: { fk: "companies" },
      targetPersonId: { fk: "people" },
      targetOpportunityId: { fk: "opportunities" },
    },
    defaults: { noteId: null, targetCompanyId: null, targetPersonId: null, targetOpportunityId: null },
    metadataId: "6a000000-0000-4000-8000-000000000006",
  },
  taskTargets: {
    singular: "taskTarget",
    fields: {
      taskId: { fk: "tasks" },
      targetCompanyId: { fk: "companies" },
      targetPersonId: { fk: "people" },
      targetOpportunityId: { fk: "opportunities" },
    },
    defaults: { taskId: null, targetCompanyId: null, targetPersonId: null, targetOpportunityId: null },
    metadataId: "6a000000-0000-4000-8000-000000000007",
  },
  workspaceMembers: {
    singular: "workspaceMember",
    fields: { name: "fullName", userEmail: "text" },
    defaults: { name: { firstName: "", lastName: "" }, userEmail: "" },
    metadataId: "6a000000-0000-4000-8000-000000000008",
  },
};

const PLURALS = Object.keys(OBJECTS) as Plural[];
const TASK_STATUSES = ["TODO", "IN_PROGRESS", "DONE"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The UUID versions Twenty v2.63.0 takes as ids: 1 to 5. */
const TAKEN_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@"]+@[^\s@"]+\.[^\s@"]+$/;
const DEFAULT_PAGE = 60;
const MAX_PAGE = 200;
const MAX_BATCH = 60;
/** Calling codes the fake reads a phone's first digits by, longest first. */
const CALLING_CODES: readonly { readonly code: string; readonly country: string; readonly digits: number }[] = [
  { code: "353", country: "IE", digits: 9 },
  { code: "44", country: "GB", digits: 10 },
  { code: "49", country: "DE", digits: 11 },
  { code: "33", country: "FR", digits: 9 },
  { code: "61", country: "AU", digits: 9 },
  { code: "91", country: "IN", digits: 10 },
  { code: "1", country: "US", digits: 10 },
];

/** A record as the fake stores it. */
interface Row {
  id: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  [field: string]: unknown;
}

/** An answer the next request gets, instead of what it would have. */
export type FakeTwentyInjection =
  | FaultPoint
  | HarnessAnswer
  | {
      readonly status: number;
      readonly headers?: Readonly<Record<string, string>>;
      readonly body?: CrmValue;
    };

function isFaultPoint(injection: FakeTwentyInjection): injection is FaultPoint {
  return injection === "before" || injection === "after_commit" || injection === "after_response";
}

function json(status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

/** Twenty's REST error body. */
function restError(
  status: number,
  error: string,
  message: string,
  code?: string,
): Response {
  return json(status, { statusCode: status, error, messages: [message], ...(code ? { code } : {}) });
}

const badRequest = (message: string) => restError(400, "BadRequestException", message);
const notFound = () => restError(404, "NotFoundException", "Record not found");

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A field path's value in a row: `emails.primaryEmail`. */
function pathValue(row: Readonly<Row>, path: string): unknown {
  let value: unknown = row;
  for (const part of path.split(".")) {
    value = typeof value === "object" && value !== null ? (value as Record<string, unknown>)[part] : undefined;
  }
  return value;
}

/** SQL's LIKE as a regular expression: `%` any run, `_` any one character. */
function likeRegex(pattern: string, insensitive: boolean): RegExp {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll("%", ".*").replaceAll("_", ".");
  return new RegExp(`^${escaped}$`, insensitive ? "is" : "s");
}

/** A parsed filter: a test of a row. */
type Filter = (row: Readonly<Row>) => boolean;

/** Splits `a,b(c,d),"e,f"` at its top-level commas. */
function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === "(") depth += 1;
    else if (!quoted && char === ")") depth -= 1;
    else if (!quoted && depth === 0 && char === ",") {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

/** Parses Twenty's REST filter syntax; throws a message for what it can't read. */
function parseFilter(text: string): Filter {
  const trimmed = text.trim();
  const group = /^(and|or|not)\((.*)\)$/s.exec(trimmed);
  if (group) {
    const parts = splitTop(group[2] as string).map(parseFilter);
    if (group[1] === "and") return (row) => parts.every((part) => part(row));
    if (group[1] === "or") return (row) => parts.some((part) => part(row));
    const [inner] = parts;
    if (!inner) throw new Error("not() takes one filter");
    return (row) => !inner(row);
  }
  const leaf = /^([A-Za-z][\w.]*)\[(\w+)\]:(.*)$/s.exec(trimmed);
  if (!leaf) throw new Error(`can't read the filter ${trimmed}`);
  const [, path, op, rawValue] = leaf as unknown as [string, string, string, string];
  const value = rawValue.startsWith('"') && rawValue.endsWith('"') ? rawValue.slice(1, -1) : rawValue;
  const compare = (row: Readonly<Row>) => pathValue(row, path);
  switch (op) {
    case "eq":
      return (row) => String(compare(row) ?? "") === value && compare(row) !== null;
    case "neq":
      return (row) => String(compare(row) ?? "") !== value;
    case "gt":
      return (row) => compare(row) !== null && String(compare(row)) > value;
    case "gte":
      return (row) => compare(row) !== null && String(compare(row)) >= value;
    case "lt":
      return (row) => compare(row) !== null && String(compare(row)) < value;
    case "lte":
      return (row) => compare(row) !== null && String(compare(row)) <= value;
    case "like":
    case "ilike": {
      const regex = likeRegex(value, op === "ilike");
      return (row) => typeof compare(row) === "string" && regex.test(compare(row) as string);
    }
    case "is":
      if (value === "NULL") return (row) => compare(row) === null || compare(row) === undefined;
      if (value === "NOT_NULL") return (row) => compare(row) !== null && compare(row) !== undefined;
      throw new Error(`is takes NULL or NOT_NULL, not ${value}`);
    default:
      throw new Error(`the fake doesn't read the filter operator ${op}`);
  }
}

/** A cursor: the sort keys of a row, as Twenty encodes them (base64 of JSON). */
function encodeCursor(keys: Readonly<Record<string, unknown>>): string {
  return btoa(JSON.stringify(keys));
}

function decodeCursor(cursor: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(atob(cursor)) as unknown;
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The fake: its state and API (`fetch`), contexts to call it through (`context`), and its harness
 * for the conformance suite (`harness`). It holds no adapter of its own: the Twenty adapter is
 * tested against it as against the real thing.
 */
export class FakeTwenty {
  /** The credential it takes. */
  readonly token: string;
  readonly clientIds: boolean;
  readonly #options: FakeTwentyOptions;
  readonly #stages: readonly { readonly value: string; readonly label: string }[];
  readonly #rows = new Map<Plural, Map<string, Row>>();
  readonly #custom = new Map<Plural, Set<string>>();
  readonly #injections: FakeTwentyInjection[] = [];
  readonly #fault: ((method: string) => FaultPoint | null) | null;
  #clock: number;
  #ids = 0;
  #window = { start: 0, count: 0 };
  readonly workspace = { id: "4cabd4c6-d31b-40ea-b970-23c66d5d3212", displayName: "Earshot test" };
  /** Every request it answered or failed: method, path, and any fault it met. */
  readonly calls: { method: string; path: string; fault: FaultPoint | null }[] = [];

  constructor(options: FakeTwentyOptions = {}) {
    this.#options = options;
    this.clientIds = options.clientIds ?? false;
    // Made at runtime, never a literal shaped like a real key.
    this.token = options.token ?? ["fake", "twenty", crypto.randomUUID()].join("-");
    this.#stages = options.stages ?? FAKE_TWENTY_STAGES;
    this.#fault = options.faults ? faultSchedule(options.faults) : null;
    this.#clock = Date.parse(options.start ?? "2026-11-30T12:00:00.000Z");
    this.#window.start = this.#clock;
    for (const plural of PLURALS) {
      this.#rows.set(plural, new Map());
      this.#custom.set(plural, new Set());
    }
    for (const member of options.members ?? [FAKE_TWENTY_MEMBER]) {
      this.#insert("workspaceMembers", member.id, {
        name: { firstName: member.firstName, lastName: member.lastName },
        userEmail: member.email,
      });
    }
  }

  // ── The clock, injections, and state ──

  now(): number {
    return this.#clock;
  }

  advance(ms: number): void {
    this.#clock += ms;
  }

  /** Makes the next request's answer this one: a fault, a canned answer, or a careless error. */
  inject(injection: FakeTwentyInjection): void {
    this.#injections.push(injection);
  }

  /** Every live (not deleted) record of an object, as stored. */
  rows(plural: Plural): readonly Readonly<Row>[] {
    return [...(this.#rows.get(plural)?.values() ?? [])].filter((row) => row.deletedAt === null);
  }

  /** Whether an object has a custom field (the marker field, once the metadata API made it). */
  hasField(plural: Plural, name: string): boolean {
    return this.#custom.get(plural)?.has(name) ?? false;
  }

  /** A context to call the fake through, adding `token` (its own by default) as the credential. */
  context(options: { readonly token?: string } = {}): CrmContext {
    const token = options.token ?? this.token;
    return {
      connection: {
        id: "7c1f2e3d-4a5b-4c6d-8e7f-9a0b1c2d3e4f",
        accountId: this.workspace.id,
        apiBase: FAKE_TWENTY_API,
      },
      fetch: (request) => {
        const headers = new Headers(request.headers);
        headers.set("authorization", `Bearer ${token}`);
        return this.fetch(new Request(request, { headers }));
      },
    };
  }

  /** The conformance suite's way into the fake, through its own API (./twenty-harness.ts). */
  harness(): ConformanceHarness {
    return twentyHarness({
      context: () => this.context(),
      secret: this.token,
      refusedContext: () => this.context({ token: ["fake", "twenty", "refused"].join("-") }),
      respond: (answer) => this.inject(answer),
    });
  }

  /**
   * Answers one request, as Twenty: an injected answer or a seeded fault first, then the
   * credential, the rate limit, and the route. A fault before the request, or after the commit,
   * rejects as a network error does; one after the response answers a body that fails to read.
   */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const call = { method: request.method, path: `${url.pathname}${url.search}`, fault: null as FaultPoint | null };
    this.calls.push(call);
    const injected = this.#injections.shift();
    let fault: FaultPoint | null = null;
    if (injected === undefined) fault = this.#fault?.(request.method) ?? null;
    else if (isFaultPoint(injected)) fault = injected;
    else return this.#answer(injected, request);
    call.fault = fault;
    if (fault === "before") throw new TypeError("network error: the request never reached Twenty");

    const graphql = url.pathname === "/graphql" || url.pathname === "/metadata";
    const authorization = request.headers.get("authorization");
    if (authorization === null) {
      return restError(403, "FORBIDDEN_EXCEPTION", "Missing authentication token");
    }
    if (authorization !== `Bearer ${this.token}`) {
      return graphql
        ? json(200, { errors: [{ message: "Token invalid.", extensions: { code: "UNAUTHENTICATED" } }] })
        : json(401, { statusCode: 401, messages: ["Token invalid."], error: "UNAUTHENTICATED" });
    }
    const limit = this.#options.rateLimit;
    if (limit) {
      if (this.#clock - this.#window.start >= limit.windowMs) this.#window = { start: this.#clock, count: 0 };
      if (this.#window.count >= limit.limit) {
        const wait = Math.max(1, Math.ceil((this.#window.start + limit.windowMs - this.#clock) / 1000));
        return graphql ? this.#graphqlLimited(limit.limit, wait) : this.#limited(limit.limit, wait);
      }
      this.#window.count += 1;
    }

    const response = await this.#route(request, url);
    if (fault === "after_commit") {
      throw new TypeError("network error: the connection dropped before Twenty answered");
    }
    if (fault === "after_response") {
      const cut = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new TypeError("network error: the connection dropped mid-answer"));
        },
      });
      return new Response(cut, { status: response.status, headers: response.headers });
    }
    return response;
  }

  /** Twenty's REST 429, as v2.63.0 answered it. */
  #limited(limit: number, wait: number): Response {
    return json(
      429,
      {
        statusCode: 429,
        error: "RATE_LIMITED",
        messages: [`Rate limit exceeded for apiKey: ${limit} requests per 60s.`],
        limitKind: "speed",
        exhaustedKind: "limit",
        limit,
        remaining: 0,
        periodCount: 60,
        periodUnit: "second",
        retryAfterSeconds: wait,
      },
      {
        "retry-after": String(wait),
        "x-ratelimit-limit": String(limit),
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(Math.ceil(this.#clock / 1000) + wait),
      },
    );
  }

  /** Twenty's GraphQL 429: status 200, coded in `extensions`. */
  #graphqlLimited(limit: number, wait: number): Response {
    return json(200, {
      data: null,
      errors: [
        {
          message: `Rate limit exceeded for apiKey: ${limit} requests per 60s.`,
          extensions: { subCode: "RATE_LIMITED", retryAfterMs: wait * 1000, limit, remaining: 0 },
        },
      ],
    });
  }

  #answer(injection: Exclude<FakeTwentyInjection, FaultPoint>, request: Request): Response {
    if (injection === "rate_limited") return this.#limited(100, 1);
    if (injection === "echo_credential") {
      // A careless CRM: the request's credential, quoted back in an error's words.
      const authorization = request.headers.get("authorization") ?? "";
      return json(401, {
        statusCode: 401,
        error: "UNAUTHENTICATED",
        messages: [`Token invalid: ${authorization}`],
        echoed: authorization.replace(/^Bearer /, ""),
      });
    }
    return json(injection.status, injection.body ?? {}, injection.headers ?? {});
  }

  async #route(request: Request, url: URL): Promise<Response> {
    const method = request.method;
    if (url.pathname === "/metadata" && method === "POST") return this.#metadataGraphql(request);
    if (url.pathname === "/graphql" && method === "POST") return this.#coreGraphql(request);
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (parts[0] !== "rest") return restError(404, "NotFoundException", "Cannot find the route");
    if (parts[1] === "metadata") {
      if (parts[2] === "fields" && method === "POST") return this.#createField(await bodyOf(request));
      return restError(404, "NotFoundException", "Cannot find the route");
    }
    if (parts[1] === "batch") {
      const plural = parts[2] as Plural;
      if (!(plural in OBJECTS) || method !== "POST") return restError(404, "NotFoundException", "Cannot find the route");
      return this.#batch(plural, await bodyOf(request));
    }
    const plural = parts[1] as Plural;
    if (!(plural in OBJECTS)) return restError(404, "NotFoundException", "Cannot find the route");
    const id = parts[2];
    if (id === undefined) {
      if (method === "GET") return this.#list(plural, url);
      if (method === "POST") return this.#create(plural, await bodyOf(request));
      return restError(405, "MethodNotAllowedException", "Method not allowed");
    }
    if (!UUID.test(id)) return badRequest(`'${id}' is not a valid UUID`);
    const row = this.#rows.get(plural)?.get(id);
    if (row === undefined || row.deletedAt !== null) return notFound();
    const singular = capitalized(OBJECTS[plural].singular);
    if (method === "GET") return json(200, { data: { [OBJECTS[plural].singular]: this.#public(plural, row) } });
    if (method === "PATCH") return this.#update(plural, row, await bodyOf(request));
    if (method === "DELETE") {
      this.#tick();
      row.deletedAt = new Date(this.#clock).toISOString();
      row.updatedAt = row.deletedAt;
      return json(200, { data: { [`delete${singular}`]: { id: row.id } } });
    }
    return restError(405, "MethodNotAllowedException", "Method not allowed");
  }

  /** Moves the clock 1 ms, so each change's time is later than the last. */
  #tick(): void {
    this.#clock += 1;
  }

  #nextId(): string {
    this.#ids += 1;
    const tail = this.#ids.toString(16).padStart(12, "0");
    return `0f0f0f0f-0000-4000-8000-${tail}`;
  }

  #insert(plural: Plural, id: string, values: Readonly<Record<string, unknown>>): Row {
    this.#tick();
    const at = new Date(this.#clock).toISOString();
    const row: Row = {
      ...structuredClone(OBJECTS[plural].defaults),
      ...Object.fromEntries([...(this.#custom.get(plural) ?? [])].map((name) => [name, null])),
      ...structuredClone(values),
      id,
      createdAt: at,
      updatedAt: at,
      deletedAt: null,
    };
    this.#rows.get(plural)?.set(id, row);
    return row;
  }

  /** A row as Twenty answers it. */
  #public(_plural: Plural, row: Readonly<Row>): Record<string, unknown> {
    return structuredClone(row) as Record<string, unknown>;
  }

  /** Each field of a body, checked and read into its stored form; a 400 for the first it refuses. */
  #values(
    plural: Plural,
    body: Readonly<Record<string, unknown>>,
    existing: Readonly<Row> | null,
  ): Record<string, unknown> | Response {
    const spec = OBJECTS[plural];
    const out: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(body)) {
      if (field === "id") continue;
      const kind = spec.fields[field] ?? (this.hasField(plural, field) ? ("text" as const) : undefined);
      if (kind === undefined) return badRequest(`Object ${spec.singular} doesn't have any "${field}" field.`);
      if (value === null) {
        out[field] = null;
        continue;
      }
      if (typeof kind === "object") {
        if (typeof value !== "string" || !TAKEN_UUID.test(value)) {
          return badRequest(`Invalid UUID value '${String(value)}' for field "${field}"`);
        }
        const target = this.#rows.get(kind.fk)?.get(value);
        if (target === undefined || target.deletedAt !== null) {
          return badRequest(
            `insert or update on table "${spec.singular}" violates foreign key constraint "FK_${spec.singular}_${field}"`,
          );
        }
        out[field] = value;
        continue;
      }
      switch (kind) {
        case "text":
          if (typeof value !== "string") return badRequest(`Invalid value "${String(value)}" for field "${field}"`);
          out[field] = value;
          break;
        case "fullName": {
          const name = value as { firstName?: unknown; lastName?: unknown };
          out[field] = {
            firstName: typeof name.firstName === "string" ? name.firstName : "",
            lastName: typeof name.lastName === "string" ? name.lastName : "",
          };
          break;
        }
        case "emails": {
          const emails = value as { primaryEmail?: unknown; additionalEmails?: unknown };
          const primary = emails.primaryEmail;
          if (primary !== undefined && primary !== "" && (typeof primary !== "string" || !EMAIL.test(primary))) {
            return badRequest(`Invalid string value '${String(primary)}' for email field "${field}.primaryEmail"`);
          }
          // A patch of the primary email keeps the others (Twenty v2.63.0).
          const before = (existing?.[field] ?? EMPTY_EMAILS) as Record<string, unknown>;
          out[field] = {
            primaryEmail: typeof primary === "string" ? primary : before.primaryEmail,
            additionalEmails: Array.isArray(emails.additionalEmails)
              ? emails.additionalEmails
              : before.additionalEmails,
          };
          break;
        }
        case "phones": {
          const phones = value as { primaryPhoneNumber?: unknown };
          const said = phones.primaryPhoneNumber;
          if (said === undefined || said === "") {
            out[field] = { ...EMPTY_PHONES };
            break;
          }
          const parsed = typeof said === "string" ? parsePhone(said) : null;
          if (parsed === null) {
            return restError(400, "Error", `Provided phone number is invalid ${String(said)}`, "INVALID_PHONE_NUMBER");
          }
          // A patch of the phones replaces them whole: Twenty v2.63.0 clears additional phones.
          out[field] = { ...parsed, additionalPhones: [] };
          break;
        }
        case "select": {
          const options = field === "stage" ? this.#stages.map((stage) => stage.value) : TASK_STATUSES;
          if (typeof value !== "string" || !options.includes(value)) {
            return badRequest(
              `Invalid value "${String(value)}" for field "${field}". Valid values are: ${options.join(", ")}`,
            );
          }
          out[field] = value;
          break;
        }
        case "currency": {
          const amount = value as { amountMicros?: unknown; currencyCode?: unknown };
          const micros = amount.amountMicros;
          if (micros !== null && (typeof micros !== "number" || !Number.isFinite(micros))) {
            return badRequest(`Invalid value "${String(micros)}" for field "${field}.amountMicros"`);
          }
          out[field] = {
            amountMicros: micros ?? null,
            currencyCode: typeof amount.currencyCode === "string" ? amount.currencyCode : null,
          };
          break;
        }
        case "dateTime": {
          if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
            return badRequest(`Invalid value "${String(value)}" for field "${field}"`);
          }
          out[field] = new Date(value).toISOString();
          break;
        }
        case "richText": {
          const body2 = value as { markdown?: unknown; blocknote?: unknown };
          out[field] = {
            blocknote: typeof body2.blocknote === "string" ? body2.blocknote : null,
            markdown: typeof body2.markdown === "string" ? body2.markdown : "",
          };
          break;
        }
      }
    }
    return out;
  }

  /** A unique value another live row already holds: a person's email, or a target's pair. */
  #taken(plural: Plural, values: Readonly<Record<string, unknown>>, self: string | null): string | null {
    if (plural === "people") {
      const email = (values.emails as { primaryEmail?: unknown } | undefined)?.primaryEmail;
      if (typeof email === "string" && email !== "") {
        const wanted = email.toLowerCase();
        const holder = this.rows("people").find(
          (row) =>
            row.id !== self &&
            String((row.emails as { primaryEmail?: unknown }).primaryEmail ?? "").toLowerCase() === wanted,
        );
        if (holder) return "person.IDX_UNIQUE_person_primary_email";
      }
    }
    if (plural === "noteTargets" || plural === "taskTargets") {
      const parent = plural === "noteTargets" ? "noteId" : "taskId";
      const fields = [parent, "targetCompanyId", "targetPersonId", "targetOpportunityId"];
      const same = this.rows(plural).find(
        (row) => row.id !== self && fields.every((field) => (row[field] ?? null) === (values[field] ?? null)),
      );
      if (same) return `${OBJECTS[plural].singular}.IDX_UNIQUE_${OBJECTS[plural].singular}_pair`;
    }
    return null;
  }

  #create(plural: Plural, body: Readonly<Record<string, unknown>>): Response {
    const made = this.#make(plural, body);
    if (made instanceof Response) return made;
    const singular = capitalized(OBJECTS[plural].singular);
    return json(201, { data: { [`create${singular}`]: this.#public(plural, made) } });
  }

  #make(plural: Plural, body: Readonly<Record<string, unknown>>): Row | Response {
    const spec = OBJECTS[plural];
    const clientId = body.id;
    if (clientId !== undefined) {
      if (!this.clientIds) return badRequest(`Object ${spec.singular} doesn't have any "id" field.`);
      if (typeof clientId !== "string" || !TAKEN_UUID.test(clientId)) {
        return restError(400, "Error", `Value "${String(clientId)}" is not a valid UUID`, "INVALID_QUERY_INPUT");
      }
      const existing = this.#rows.get(plural)?.get(clientId);
      if (existing !== undefined && existing.deletedAt === null) {
        return badRequest(
          `A duplicate entry was detected: unique constraint ${spec.singular}.${spec.singular}_pkey was violated`,
        );
      }
    }
    const values = this.#values(plural, body, null);
    if (values instanceof Response) return values;
    const taken = this.#taken(plural, values, null);
    if (taken !== null) return badRequest(`A duplicate entry was detected: unique constraint ${taken} was violated`);
    return this.#insert(plural, typeof clientId === "string" ? clientId : this.#nextId(), values);
  }

  #update(plural: Plural, row: Row, body: Readonly<Record<string, unknown>>): Response {
    const values = this.#values(plural, body, row);
    if (values instanceof Response) return values;
    const merged = { ...row, ...values };
    const taken = this.#taken(plural, merged, row.id);
    if (taken !== null) return badRequest(`A duplicate entry was detected: unique constraint ${taken} was violated`);
    this.#tick();
    Object.assign(row, values);
    row.updatedAt = new Date(this.#clock).toISOString();
    const singular = capitalized(OBJECTS[plural].singular);
    return json(200, { data: { [`update${singular}`]: this.#public(plural, row) } });
  }

  #batch(plural: Plural, body: unknown): Response {
    if (!Array.isArray(body)) return badRequest("A batch is a list of records");
    if (body.length > MAX_BATCH) return badRequest(`A batch holds at most ${MAX_BATCH} records`);
    const made: Row[] = [];
    for (const item of body) {
      const row = this.#make(plural, (item ?? {}) as Record<string, unknown>);
      if (row instanceof Response) return row;
      made.push(row);
    }
    return json(201, {
      data: { [`create${capitalized(plural)}`]: made.map((row) => this.#public(plural, row)) },
    });
  }

  #list(plural: Plural, url: URL): Response {
    let filter: Filter = () => true;
    const filterText = url.searchParams.get("filter");
    if (filterText !== null) {
      try {
        filter = parseFilter(filterText);
      } catch (error) {
        return badRequest(error instanceof Error ? error.message : "bad filter");
      }
    }
    const limitText = url.searchParams.get("limit");
    const asked = limitText === null ? DEFAULT_PAGE : Number(limitText);
    if (!Number.isInteger(asked) || asked < 1) return badRequest(`Invalid limit ${String(limitText)}`);
    const size = Math.min(asked, MAX_PAGE);
    const order = (url.searchParams.get("order_by") ?? "id[AscNullsFirst]")
      .split(",")
      .map((item) => /^(\w+)\[(Asc|Desc)\w*\]$/.exec(item.trim()))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => ({ field: match[1] as string, desc: match[2] === "Desc" }));
    if (!order.some((item) => item.field === "id")) order.push({ field: "id", desc: false });
    const keyOf = (row: Readonly<Row>) => Object.fromEntries(order.map((item) => [item.field, row[item.field] ?? null]));
    const compare = (a: Readonly<Record<string, unknown>>, b: Readonly<Record<string, unknown>>) => {
      for (const item of order) {
        const left = String(a[item.field] ?? "");
        const right = String(b[item.field] ?? "");
        if (left !== right) return (left < right ? -1 : 1) * (item.desc ? -1 : 1);
      }
      return 0;
    };
    const all = this.rows(plural)
      .filter(filter)
      .sort((a, b) => compare(keyOf(a), keyOf(b)));
    const afterText = url.searchParams.get("starting_after");
    const after = afterText === null ? null : decodeCursor(afterText);
    if (afterText !== null && after === null) return badRequest("Invalid cursor");
    const rest = after === null ? all : all.filter((row) => compare(keyOf(row), after) > 0);
    const page = rest.slice(0, size);
    const first = page[0];
    const last = page.at(-1);
    return json(200, {
      data: { [plural]: page.map((row) => this.#public(plural, row)) },
      totalCount: all.length,
      pageInfo: {
        startCursor: first ? encodeCursor(keyOf(first)) : null,
        endCursor: last ? encodeCursor(keyOf(last)) : null,
        hasNextPage: rest.length > page.length,
        hasPreviousPage: after !== null,
      },
    });
  }

  #createField(body: Readonly<Record<string, unknown>>): Response {
    const plural = PLURALS.find((candidate) => OBJECTS[candidate].metadataId === body.objectMetadataId);
    if (plural === undefined) return restError(400, "METADATA_VALIDATION_ERROR", "Object metadata not found");
    const name = body.name;
    if (typeof name !== "string" || !/^[a-z][A-Za-z0-9]*$/.test(name) || body.type !== "TEXT") {
      return restError(400, "METADATA_VALIDATION_ERROR", "The fake makes text fields with camelCase names only");
    }
    if (name in OBJECTS[plural].fields || this.hasField(plural, name)) {
      return json(400, {
        statusCode: 400,
        error: "METADATA_VALIDATION_ERROR",
        message: "Multiple validation errors occurred while creating fields",
        errors: {
          fieldMetadata: [
            {
              status: "fail",
              errors: [
                {
                  code: "NOT_AVAILABLE",
                  value: name,
                  message: `Name "${name}" is not available as it is already used by another field`,
                },
              ],
            },
          ],
        },
      });
    }
    this.#custom.get(plural)?.add(name);
    for (const row of this.#rows.get(plural)?.values() ?? []) row[name] ??= null;
    return json(201, {
      id: crypto.randomUUID(),
      name,
      label: body.label ?? name,
      type: "TEXT",
      objectMetadataId: body.objectMetadataId,
      isNullable: true,
      isUnique: false,
    });
  }

  #metadataGraphql(request: Request): Promise<Response> {
    return graphqlBody(request).then(({ query }) => {
      if (/\bcurrentWorkspace\b/.test(query)) {
        return json(200, { data: { currentWorkspace: { ...this.workspace } } });
      }
      if (/\bobjects\s*\(/.test(query)) {
        const edges = PLURALS.map((plural) => {
          const spec = OBJECTS[plural];
          const fields = [
            ...["id", "createdAt", "updatedAt", "deletedAt"].map((name) => ({ name, type: "UUID", options: null })),
            ...Object.entries(spec.fields).map(([name, kind]) => ({
              name,
              type: typeof kind === "object" ? "RELATION" : kind.toUpperCase(),
              options:
                plural === "opportunities" && name === "stage"
                  ? this.#stages.map((stage, position) => ({ ...stage, position, id: crypto.randomUUID() }))
                  : plural === "tasks" && name === "status"
                    ? TASK_STATUSES.map((value, position) => ({ value, label: value, position }))
                    : null,
            })),
            ...[...(this.#custom.get(plural) ?? [])].map((name) => ({ name, type: "TEXT", options: null })),
          ];
          return {
            node: {
              id: spec.metadataId,
              nameSingular: spec.singular,
              fields: { edges: fields.map((node) => ({ node })) },
            },
          };
        });
        return json(200, { data: { objects: { edges } } });
      }
      return graphqlRefusal(query);
    });
  }

  async #coreGraphql(request: Request): Promise<Response> {
    const { query, variables } = await graphqlBody(request);
    const root = /\b(companies|people|opportunities)\s*\(/.exec(query)?.[1] as Plural | undefined;
    if (root === undefined) return graphqlRefusal(query);
    const since = ((variables.filter as { updatedAt?: { gte?: unknown } } | undefined)?.updatedAt?.gte ?? null) as
      | string
      | null;
    const first = typeof variables.first === "number" ? Math.min(variables.first, MAX_PAGE) : DEFAULT_PAGE;
    const after = typeof variables.after === "string" ? decodeCursor(variables.after) : null;
    const key = (row: Readonly<Row>) => `${row.updatedAt}|${row.id}`;
    const all = this.rows(root)
      .filter((row) => since === null || row.updatedAt >= new Date(since).toISOString())
      .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    const afterKey = after === null ? null : `${String(after.updatedAt)}|${String(after.id)}`;
    const rest = afterKey === null ? all : all.filter((row) => key(row) > afterKey);
    const page = rest.slice(0, first);
    const cursorOf = (row: Readonly<Row>) => encodeCursor({ updatedAt: row.updatedAt, id: row.id });
    return json(200, {
      data: {
        [root]: {
          edges: page.map((row) => ({ cursor: cursorOf(row), node: this.#public(root, row) })),
          pageInfo: {
            hasNextPage: rest.length > page.length,
            endCursor: page.length > 0 ? cursorOf(page.at(-1) as Row) : null,
          },
        },
      },
    });
  }
}

/** A phone as Twenty splits it: an international number, by its calling code; null when it can't. */
function parsePhone(said: string): {
  primaryPhoneNumber: string;
  primaryPhoneCallingCode: string;
  primaryPhoneCountryCode: string;
} | null {
  const compact = said.replace(/[\s().-]/g, "");
  if (!/^\+\d{8,15}$/.test(compact)) return null;
  const digits = compact.slice(1);
  for (const code of CALLING_CODES) {
    if (digits.startsWith(code.code) && digits.length - code.code.length === code.digits) {
      return {
        primaryPhoneNumber: digits.slice(code.code.length),
        primaryPhoneCallingCode: `+${code.code}`,
        primaryPhoneCountryCode: code.country,
      };
    }
  }
  return null;
}

async function bodyOf(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text === "") return {};
  return JSON.parse(text) as Record<string, unknown>;
}

async function graphqlBody(
  request: Request,
): Promise<{ query: string; variables: Readonly<Record<string, unknown>> }> {
  const body = (await bodyOf(request)) as { query?: unknown; variables?: unknown };
  return {
    query: typeof body.query === "string" ? body.query : "",
    variables:
      typeof body.variables === "object" && body.variables !== null
        ? (body.variables as Record<string, unknown>)
        : {},
  };
}

/** A query the fake doesn't serve, refused as Twenty refuses a field its schema lacks. */
function graphqlRefusal(query: string): Response {
  const field = /\{\s*(\w+)/.exec(query)?.[1] ?? "unknown";
  return json(200, {
    errors: [
      {
        message: `Cannot query field "${field}" on type "Query".`,
        extensions: { code: "GRAPHQL_VALIDATION_FAILED" },
      },
    ],
  });
}

/** A Twenty fake: `clientIds` false by default, the cautious reading (ADR-0042). */
export function fakeTwenty(options: FakeTwentyOptions = {}): FakeTwenty {
  return new FakeTwenty(options);
}
