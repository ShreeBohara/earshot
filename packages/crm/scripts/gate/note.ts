import { isDeepStrictEqual } from "node:util";
import { ExternalRef, ProposalReviewedV3 } from "@earshot/core";
import type {
  CrmAdapter,
  CrmContext,
  CrmSchema,
  RequestPreview,
  WriteOutcome,
} from "../../src/adapter";
import { idempotencyKey, marker } from "../../src/markers";
import { defaultMapping } from "../../src/plan/mapping";
import { CREDENTIAL_PREVIEW } from "../../src/redact";
import {
  mirrorRef,
  planInput,
  proposalView,
  reviewView,
  testUuid,
} from "../../src/testing/proposals";

export const FIXTURE_COMPANY = "Earshot WP10 disposable company";
export const APPROVED_BODY =
  "Earshot WP10 synthetic verification. Approved for the disposable company.";
const PROPOSED_BODY = "Earshot WP10 draft. Replace this before syncing.";

export function requireCheck(condition: unknown): asserts condition {
  if (!condition) throw new Error("CRM gate verification failed");
}

export function sameRef(a: ExternalRef, b: ExternalRef): boolean {
  return a.object === b.object && a.id === b.id;
}

export async function prepareNote(
  adapter: CrmAdapter,
  ctx: CrmContext,
  schema: CrmSchema,
  company: ExternalRef,
  reviewId: string,
  at: string,
) {
  const target = mirrorRef(company, FIXTURE_COMPANY, testUuid(1));
  const proposal = proposalView("note", { body: PROPOSED_BODY }, { linked: target }, { ts: at });
  const { seq, ts, editDiff, ...fields } = reviewView({
    id: reviewId,
    entityId: target.entityId,
    editDiff: { body: { before: PROPOSED_BODY, after: APPROVED_BODY } },
  });
  const storedApproval = ProposalReviewedV3.parse({
    ...fields,
    proposalId: proposal.proposalId,
    editDiff,
  });
  const review = { ...fields, editDiff: storedApproval.editDiff ?? null, seq, ts };
  const key = await idempotencyKey(proposal.proposalId, review.reviewId);
  const markers = await Promise.all([marker(key, 0), marker(key, 1)]);
  const planned = adapter.plan(
    planInput({
      proposal,
      review,
      target,
      schema,
      mapping: defaultMapping(schema, adapter.capabilities),
      key,
      markers,
    }),
  );
  requireCheck(planned.ok);
  const split = adapter.provider === "twenty";
  const { plan } = planned;
  const [note, link] = plan.writes;
  requireCheck(
    plan.checks.length === 0 &&
      plan.writes.length === (split ? 2 : 1) &&
      note?.index === 0 &&
      note.op === "create" &&
      note.object === "note" &&
      note.marker === markers[0] &&
      note.ref === null &&
      (!split ||
        (link?.index === 1 &&
          link.op === "associate" &&
          link.object === "note" &&
          link.marker === markers[1] &&
          link.ref !== null &&
          "write" in link.ref &&
          link.ref.write === 0 &&
          note.associate.length === 0)),
  );
  const links = (split ? link : note)?.associate;
  const destination = links?.[0]?.to;
  requireCheck(
    links?.length === 1 &&
      destination &&
      !("write" in destination) &&
      sameRef(destination, company),
  );
  const preview = adapter.requests(plan, ctx);
  requireCheck(
    preview.length === plan.writes.length &&
      preview.every(
        (r) =>
          r.method === "POST" &&
          new URL(r.url).origin === ctx.connection.apiBase &&
          r.headers.authorization === CREDENTIAL_PREVIEW &&
          r.headers["content-type"] === "application/json",
      ),
  );
  const expectedBody = `${APPROVED_BODY}\n\nvia Earshot · ref ${note.marker}`;
  return { plan, note, link, preview, expectedBody };
}

export async function compareMutation(request: Request, preview: RequestPreview) {
  requireCheck(
    request.method === preview.method &&
      request.url === preview.url &&
      request.headers.get("authorization") === null &&
      request.headers.get("content-type") === "application/json" &&
      isDeepStrictEqual(await request.clone().json(), preview.body),
  );
}

export function checkOutcome(result: WriteOutcome, op: WriteOutcome["op"], index: number) {
  requireCheck(
    result.op === op &&
      result.index === index &&
      ExternalRef.safeParse(result.ref).success &&
      result.ref.object === "note",
  );
}
