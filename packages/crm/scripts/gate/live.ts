import { isDeepStrictEqual } from "node:util";
import type { ExternalRef } from "@earshot/core";
import type { CrmContext, CrmSchema, RequestPreview } from "../../src/adapter";
import { attioAdapter } from "../../src/attio/index";
import { hubspotAdapter } from "../../src/hubspot/index";
import { accountPath } from "../../src/hubspot/schema";
import { PROPOSED_AT } from "../../src/testing/proposals";
import {
  checkOutcome,
  compareMutation,
  FIXTURE_COMPANY,
  prepareNote,
  requireCheck,
  sameRef,
} from "./note";

const OPT_IN = "disposable-sandbox-only";
const ATTIO_WORKSPACE = "Earshot WP10 disposable workspace";
const HUBSPOT_CRM = "/crm/objects/2026-09";
const HUBSPOT_LABELS = "/crm/associations/2026-09/notes/companies/labels";
const ATTIO_OBJECT = "/v2/objects/companies";
const PORTAL_ID = /^[1-9]\d{0,19}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_CALLS = 20;

export type LiveProvider = "hubspot" | "attio";
interface LiveSettings {
  readonly token: string;
  readonly accountId: string;
  readonly companyId: string;
}

export function readLiveSettings(provider: LiveProvider, env: NodeJS.ProcessEnv): LiveSettings {
  requireCheck(env.EARSHOT_CRM_LIVE === OPT_IN);
  const token = env.EARSHOT_CRM_LIVE_TOKEN;
  const accountId = env.EARSHOT_CRM_LIVE_ACCOUNT_ID;
  const companyId = env.EARSHOT_CRM_LIVE_COMPANY_ID;
  const pattern = provider === "hubspot" ? PORTAL_ID : UUID;
  requireCheck(
    token &&
      token.length <= 4096 &&
      !/\s/.test(token) &&
      accountId &&
      pattern.test(accountId) &&
      companyId &&
      pattern.test(companyId),
  );
  return { token, accountId, companyId };
}

function objectOf(value: unknown): Record<string, unknown> {
  requireCheck(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function listOf(value: unknown): Record<string, unknown>[] {
  requireCheck(Array.isArray(value));
  return value.map(objectOf);
}

function hubspotId(value: unknown): string {
  const id = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  requireCheck(typeof id === "string" && PORTAL_ID.test(id));
  return id;
}

export async function runLiveGate(
  provider: LiveProvider,
  settings: LiveSettings,
  send: typeof fetch,
) {
  const hubspot = provider === "hubspot";
  const adapter = hubspot ? hubspotAdapter() : attioAdapter();
  const origin = hubspot ? "https://api.hubapi.com" : "https://api.attio.com";
  const company: ExternalRef = { object: "company", id: settings.companyId, url: null };
  const companyPath = hubspot
    ? `${HUBSPOT_CRM}/companies/${company.id}?properties=name`
    : `${ATTIO_OBJECT}/records/${company.id}`;
  const identityPath = hubspot ? accountPath : "/v2/self";
  const schemaPath = hubspot ? HUBSPOT_LABELS : ATTIO_OBJECT;
  const listPath = hubspot
    ? `${HUBSPOT_CRM}/companies/${company.id}/associations/notes?limit=100`
    : `/v2/notes?parent_object=companies&parent_record_id=${company.id}&limit=50&offset=0`;
  const createPath = hubspot ? `${HUBSPOT_CRM}/notes` : "/v2/notes";
  const readPaths = new Set([identityPath, companyPath, schemaPath, listPath]);
  const deadline = AbortSignal.timeout(90_000);
  let attempts = 0;
  let mutation: RequestPreview | null = null;
  let calls = 0;
  let phase = "identity";
  const ctx: CrmContext = {
    connection: { id: null, accountId: settings.accountId, apiBase: origin },
    async fetch(request, cost) {
      const url = new URL(request.url);
      const path = url.pathname + url.search;
      requireCheck(
        url.origin === origin && !url.username && !url.password && !url.hash && calls < MAX_CALLS,
      );
      if (request.method === "GET") {
        requireCheck(cost.kind === "read" && readPaths.has(path));
      } else {
        requireCheck(cost.kind === "write" && attempts === 0 && path === createPath && mutation);
        await compareMutation(request, mutation);
        attempts += 1;
      }
      calls += 1;
      const headers = new Headers(request.headers);
      headers.set("authorization", `Bearer ${settings.token}`);
      return send(
        new Request(request, {
          headers,
          redirect: "error",
          signal: AbortSignal.any([deadline, AbortSignal.timeout(15_000)]),
        }),
      );
    },
  };
  async function read(path: string) {
    const res = await ctx.fetch(new Request(origin + path), { kind: "read" });
    requireCheck(res.ok);
    return objectOf(await res.json());
  }
  async function notes() {
    const page = await read(listPath);
    requireCheck(!page.paging);
    return listOf(hubspot ? page.results : page.data);
  }

  try {
    const identity = await read(identityPath);
    if (hubspot) {
      const type =
        typeof identity.accountType === "string" ? identity.accountType.toUpperCase() : "";
      requireCheck(
        hubspotId(identity.portalId) === settings.accountId &&
          (type === "DEVELOPER_TEST" || type === "SANDBOX"),
      );
    } else {
      requireCheck(
        identity.active === true &&
          identity.workspace_id === settings.accountId &&
          identity.workspace_name === ATTIO_WORKSPACE,
      );
    }
    phase = "target";
    const target = await adapter.get(company, ["name"], ctx);
    requireCheck(target && sameRef(target.ref, company) && target.values.name === FIXTURE_COMPANY);
    requireCheck((await notes()).length === 0);

    phase = "preview";
    const metadata = await read(schemaPath);
    let type: string | number;
    if (hubspot) {
      const defaultLabels = listOf(metadata.results).filter(
        (label) => label.category === "HUBSPOT_DEFINED" && label.label === null,
      );
      const label = defaultLabels[0];
      requireCheck(defaultLabels.length === 1 && label);
      type = Number(hubspotId(label.typeId));
      requireCheck(Number.isSafeInteger(type));
    } else {
      const data = objectOf(metadata.data);
      const id = objectOf(data.id);
      requireCheck(
        data.api_slug === "companies" &&
          id.workspace_id === settings.accountId &&
          typeof id.object_id === "string" &&
          UUID.test(id.object_id),
      );
      type = id.object_id;
    }
    const schema: CrmSchema = {
      associations: [{ from: "note", to: "company", type }],
      owners: [],
      properties: [],
      stages: [],
    };
    // This is the synthetic debrief time. Attio refuses future note timestamps.
    const at = PROPOSED_AT;
    const prepared = await prepareNote(adapter, ctx, schema, company, crypto.randomUUID(), at);
    const preview = prepared.preview[0];
    requireCheck(preview && preview.url === origin + createPath);
    const expected = hubspot
      ? {
          properties: { hs_timestamp: at, hs_note_body: prepared.expectedBody },
          associations: [
            {
              to: { id: company.id },
              types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: type }],
            },
          ],
        }
      : {
          data: {
            title: "Earshot debrief",
            format: "plaintext",
            content: prepared.expectedBody,
            created_at: at,
            parent_object: "companies",
            parent_record_id: company.id,
          },
        };
    requireCheck(isDeepStrictEqual(preview.body, expected));
    mutation = preview;

    phase = "delivery";
    const outcome = await adapter.execute(prepared.note, [], ctx);
    checkOutcome(outcome, "created", 0);
    requireCheck(attempts === 1);

    phase = "readback";
    const linked = await notes();
    const result = linked[0];
    requireCheck(linked.length === 1 && result);
    if (hubspot) {
      const id = hubspotId(result.toObjectId);
      requireCheck(id === outcome.ref.id);
      readPaths.add(`${HUBSPOT_CRM}/notes/${id}?properties=hs_note_body`);
      const note = await adapter.get(outcome.ref, ["hs_note_body"], ctx);
      requireCheck(
        note &&
          sameRef(note.ref, outcome.ref) &&
          note.values.hs_note_body === prepared.expectedBody,
      );
    } else {
      const id = objectOf(result.id);
      requireCheck(
        id.workspace_id === settings.accountId &&
          id.note_id === outcome.ref.id &&
          result.parent_record_id === company.id &&
          (result.parent_object === "companies" || result.parent_object === type) &&
          result.content_plaintext === prepared.expectedBody,
      );
    }

    return {
      version: 1,
      mode: "live",
      provider,
      result: "passed",
      attempts,
      matchingNotes: 1,
      matchingAssociations: 1,
    };
  } catch {
    return {
      version: 1,
      mode: "live",
      provider,
      result: attempts > 0 ? "inspect_sandbox" : "failed",
      phase,
      attempts,
    };
  }
}
