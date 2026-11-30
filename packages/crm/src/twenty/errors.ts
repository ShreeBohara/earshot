// Twenty's errors in the SDK's taxonomy (Phase 6 spec §4.2; docs/adr/0042), from the answers Twenty
// v2.63.0 gives in Docker. Its REST errors are `{ statusCode, error, messages, code? }`: 400
// `BadRequestException` for a refused value (naming the field in its message), a unique value
// already taken (a person's email, or a client id a retry repeats), or a missing linked record (a
// foreign key); 400 `INVALID_PHONE_NUMBER` for a phone it can't read; 401 `UNAUTHENTICATED`; 403
// `FORBIDDEN_EXCEPTION`; 404 `NotFoundException`; 429 `RATE_LIMITED` with `Retry-After`. Its
// GraphQL errors come with status 200, coded in `extensions`. The adapter reads a message only to
// tell these apart and to find the field it names; it never quotes one.
import type { CrmObject, ExternalRef } from "@earshot/core";
import { CrmError, errorFromResponse } from "../errors";

/** How Twenty reads in an error's words. */
export const TWENTY_CRM_NAME = "Twenty";

/** A code as a sync failure may carry it (`checkSyncEvent`'s rule): never a message. */
function shapedCode(code: string | null): string | null {
  return code !== null && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(code) ? code : null;
}

/** A CRM answer, read whole. */
export interface TwentyAnswer {
  readonly status: number;
  readonly headers: Headers;
  readonly body: unknown;
}

/** Twenty's REST error body, as far as the adapter reads it. */
interface RestErrorBody {
  readonly statusCode?: unknown;
  readonly error?: unknown;
  readonly code?: unknown;
  readonly messages?: unknown;
  readonly message?: unknown;
}

/** An error body's messages, for telling errors apart; never quoted. */
export function messagesOf(body: unknown): string[] {
  const error = (body ?? {}) as RestErrorBody;
  const list = Array.isArray(error.messages) ? error.messages : [];
  const out = list.filter((message): message is string => typeof message === "string");
  if (typeof error.message === "string") out.push(error.message);
  return out;
}

/** Twenty's code for an error: its `code` when it gives one, else its `error` category. */
export function twentyCodeOf(body: unknown): string | null {
  const error = (body ?? {}) as RestErrorBody;
  if (typeof error.code === "string") return error.code;
  if (typeof error.error === "string") return error.error;
  return null;
}

/** A unique value already taken: a person's email, a target's pair, or a client id repeated. */
export function isDuplicateEntry(body: unknown): boolean {
  return messagesOf(body).some((message) => /duplicate entry/i.test(message));
}

/** A client id repeated: the primary key's unique constraint. */
export function isPrimaryKeyTaken(body: unknown): boolean {
  return messagesOf(body).some(
    (message) => /duplicate entry/i.test(message) && /_pkey\b/.test(message),
  );
}

/** A linked record that isn't there: a foreign key the write broke. */
export function isMissingReference(body: unknown): boolean {
  return messagesOf(body).some((message) => /foreign key/i.test(message));
}

/** Each object's Twenty fields, by the proposal's field they hold (for an error that names one). */
const FIELD_OF: Readonly<Partial<Record<CrmObject, Readonly<Record<string, string>>>>> = {
  company: { name: "target" },
  contact: { name: "name", emails: "email", phones: "phone", jobTitle: "title" },
  deal: { name: "target", stage: "stage", amount: "amount", closeDate: "closeDate" },
  note: { title: "body", bodyV2: "body" },
  task: { title: "title", dueAt: "dueDate" },
};

/** The field names a message quotes: `field "emails.primaryEmail"`, `"stage" field`. */
const QUOTED_FIELD = /field "([A-Za-z][\w.]*)"|"([A-Za-z][\w.]*)" field/g;

/** The proposal's field a refused value names, from Twenty's code or message; null when none. */
export function twentyFieldOf(body: unknown, object: CrmObject | null): string | null {
  if (twentyCodeOf(body) === "INVALID_PHONE_NUMBER") return "phone";
  if (object === null) return null;
  const table = FIELD_OF[object] ?? {};
  for (const message of messagesOf(body)) {
    for (const match of message.matchAll(QUOTED_FIELD)) {
      const path = match[1] ?? match[2] ?? "";
      const field = table[path.split(".")[0] ?? ""];
      if (field !== undefined) return field;
    }
  }
  return null;
}

/**
 * The `CrmError` for a REST answer that wasn't a success, by §4.2's table with Twenty's codes: a
 * missing linked record (400, a foreign key) is `not_found`; the rest by status, the field read
 * from the code or message, the code kept when it's shaped like one.
 */
export function twentyErrorOf(
  answer: TwentyAnswer,
  object: CrmObject | null,
  existing: ExternalRef | null = null,
): CrmError {
  const code = twentyCodeOf(answer.body);
  if (answer.status === 400 && isMissingReference(answer.body)) {
    return new CrmError("not_found", `${TWENTY_CRM_NAME} has no such record`, {
      status: answer.status,
      code: shapedCode(code),
    });
  }
  const status = answer.status === 400 && existing !== null ? 409 : answer.status;
  const error = errorFromResponse(
    status,
    { code, field: twentyFieldOf(answer.body, object), existing },
    answer.headers,
    { crm: TWENTY_CRM_NAME },
  );
  if (status === answer.status) return error;
  // A taken unique value Twenty answers as a 400: a duplicate, with the record that holds it.
  return new CrmError(error.kind, error.message, {
    status: answer.status,
    code: error.code,
    existing: error.existing,
  });
}

/** A GraphQL error's code, as Twenty puts it in `extensions`. */
interface GraphqlErrorEntry {
  readonly extensions?: {
    readonly code?: unknown;
    readonly subCode?: unknown;
    readonly retryAfterMs?: unknown;
  };
}

/** The status a GraphQL error's code stands for, so it maps like a REST answer. */
function statusOfGraphqlCode(code: string | null): number {
  switch (code) {
    case "RATE_LIMITED":
      return 429;
    case "UNAUTHENTICATED":
      return 401;
    case "FORBIDDEN":
    case "FORBIDDEN_EXCEPTION":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "INTERNAL_SERVER_ERROR":
      return 500;
    default:
      return 0;
  }
}

/**
 * The `CrmError` for a GraphQL answer that carries errors (Twenty answers them with status 200),
 * or a non-success status; null when the answer is a success. A query Twenty doesn't know (its
 * schema moved) is `unknown`, which no retry fixes.
 */
export function twentyGraphqlError(answer: TwentyAnswer): CrmError | null {
  const errors = (answer.body as { errors?: unknown } | null)?.errors;
  const first = Array.isArray(errors) ? (errors[0] as GraphqlErrorEntry | undefined) : undefined;
  if (answer.status >= 200 && answer.status < 300 && first === undefined) return null;
  if (first === undefined) return twentyErrorOf(answer, null);
  const subCode = first.extensions?.subCode;
  const rawCode = typeof subCode === "string" ? subCode : first.extensions?.code;
  const code = typeof rawCode === "string" ? rawCode : null;
  const status = answer.status >= 400 ? answer.status : statusOfGraphqlCode(code);
  if (status === 0) {
    return new CrmError("unknown", `${TWENTY_CRM_NAME} refused the request`, {
      status: answer.status,
      code: shapedCode(code),
    });
  }
  const error = errorFromResponse(status, { code }, answer.headers, { crm: TWENTY_CRM_NAME });
  const wait = first.extensions?.retryAfterMs;
  if (error.kind !== "rate_limited" || typeof wait !== "number" || !(wait >= 0)) return error;
  return new CrmError(error.kind, error.message, {
    status: error.status,
    code: error.code,
    retryAfterMs: Math.ceil(wait),
  });
}
