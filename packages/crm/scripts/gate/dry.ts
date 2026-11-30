import type { CrmAdapter, CrmContext, CrmValue, WriteOutcome } from "../../src/adapter";
import { attioAdapter } from "../../src/attio/index";
import { CrmError } from "../../src/errors";
import { hubspotAdapter } from "../../src/hubspot/index";
import { resolvePreview } from "../../src/render";
import { fakeTwenty } from "../../src/testing/fake-twenty";
import type { ConformanceHarness } from "../../src/testing/harness";
import { PROPOSED_AT, testUuid } from "../../src/testing/proposals";
import { twentyAdapter } from "../../src/twenty/index";
import { FakeAttio } from "../../test/attio/fixture";
import { FakeHubSpot } from "../../test/hubspot/fixture";
import {
  checkOutcome,
  compareMutation,
  FIXTURE_COMPANY,
  prepareNote,
  requireCheck,
  sameRef,
} from "./note";

interface Fixture {
  readonly adapter: CrmAdapter;
  readonly fake: ConformanceHarness;
  dropReply(): void;
  hideLinks?(hide: boolean): void;
}

function cases(): Fixture[] {
  const twenty = fakeTwenty();
  const attio = new FakeAttio();
  const hubspot = new FakeHubSpot();
  return [
    {
      adapter: twentyAdapter(),
      fake: twenty.harness(),
      dropReply: () => twenty.inject("after_commit"),
    },
    {
      adapter: hubspotAdapter(),
      fake: hubspot,
      dropReply: () => {
        hubspot.dropActivity = true;
      },
      hideLinks: (hide) => {
        hubspot.hideActivities = hide;
      },
    },
    {
      adapter: attioAdapter(),
      fake: attio,
      dropReply: () => {
        attio.drop = true;
      },
      hideLinks: (hide) => {
        attio.hide = hide;
      },
    },
  ];
}

function bodyOf(provider: CrmAdapter["provider"], properties: Readonly<Record<string, CrmValue>>) {
  if (provider === "hubspot") return properties.hs_note_body;
  if (provider === "attio") return properties.content;
  const body = properties.bodyV2 as { readonly markdown?: CrmValue } | undefined;
  return body?.markdown;
}

async function runCase({ adapter, fake, dropReply, hideLinks }: Fixture) {
  const base = fake.context();
  const writes: Request[] = [];
  const ctx: CrmContext = {
    connection: base.connection,
    async fetch(request, cost) {
      if (cost.kind === "write") writes.push(request.clone());
      return base.fetch(request, cost);
    },
  };
  const info = await adapter.verify(ctx);
  requireCheck(info.accountId === ctx.connection.accountId);
  const schema = await adapter.schema(ctx);
  const { ref: company } = await fake.make({ object: "company", name: FIXTURE_COMPANY });

  const scenarios = [];
  for (const loseReply of [false, true]) {
    const { note, link, preview, expectedBody } = await prepareNote(
      adapter,
      ctx,
      schema,
      company,
      testUuid(loseReply ? 12 : 11),
      PROPOSED_AT,
    );
    requireCheck((await fake.find("note", note.marker)).length === 0);
    writes.length = 0;
    let result: WriteOutcome | null;
    let hiddenReadback = false;
    if (loseReply) {
      // Arm at the transport boundary: an adapter may issue reads before its mutation.
      const failure: CrmContext = {
        ...ctx,
        fetch(request, cost) {
          if (cost.kind === "write") dropReply();
          return ctx.fetch(request, cost);
        },
      };
      const error = await adapter.execute(note, [], failure).catch((reason: unknown) => reason);
      requireCheck(error instanceof CrmError && error.kind === "transient");
      if (hideLinks) {
        hideLinks(true);
        requireCheck((await adapter.reconcile(note, [], ctx)) === null);
        hiddenReadback = true;
        hideLinks(false);
      }
      result = await adapter.reconcile(note, [], ctx);
    } else {
      result = await adapter.execute(note, [], ctx);
    }
    requireCheck(result);
    checkOutcome(result, loseReply ? "found" : "created", 0);
    const outcomes = [result];
    if (link) {
      const linked = await adapter.execute(link, outcomes, ctx);
      checkOutcome(linked, "associated", 1);
      requireCheck(sameRef(result.ref, linked.ref));
      outcomes.push(linked);
    }
    requireCheck(writes.length === preview.length);
    for (const [i, request] of writes.entries()) {
      const shown = preview[i];
      requireCheck(shown);
      await compareMutation(request, resolvePreview(shown, outcomes));
    }
    const all = await fake.find("note", note.marker);
    const stored = await fake.read(result.ref);
    requireCheck(
      all.length === 1 &&
        all[0] &&
        sameRef(result.ref, all[0].ref) &&
        stored &&
        sameRef(result.ref, stored.ref) &&
        bodyOf(adapter.provider, stored.properties) === expectedBody,
    );
    const links = await fake.associations(result.ref);
    requireCheck(links.length === 1 && links[0] && sameRef(company, links[0]));
    scenarios.push({
      scenario: loseReply ? "lost_reply" : "delivered",
      previewMatched: true,
      noteWrites: 1,
      associationWrites: link ? 1 : 0,
      matchingNotes: all.length,
      matchingAssociations: links.length,
      outcome: result.op,
      ...(hideLinks && loseReply ? { hiddenReadback } : {}),
    });
  }
  return { provider: adapter.provider, scenarios };
}

export async function runDryGate() {
  const results = [];
  for (const fixture of cases()) results.push(await runCase(fixture));
  requireCheck(results.length === 3 && new Set(results.map((r) => r.provider)).size === 3);
  return { version: 1, mode: "dry", result: "passed", providers: results };
}
