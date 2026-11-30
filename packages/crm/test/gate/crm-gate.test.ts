import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { runDryGate } from "../../scripts/gate/dry";
import { type LiveProvider, readLiveSettings, runLiveGate } from "../../scripts/gate/live";
import { FIXTURE_COMPANY } from "../../scripts/gate/note";
import { attioAdapter } from "../../src/attio";
import { connection as attio, FakeAttio } from "../attio/fixture";
import { FakeHubSpot, connection as hubspot } from "../hubspot/fixture";

const TOKEN = "SYNTHETIC_CANARY_CRM_CREDENTIAL";
const OWNER_WORKSPACE = "Earshot WP10 disposable workspace";

describe("CRM offline gate", () => {
  it("executes two nonempty scenarios against each provider without global fetch", async () => {
    const fetch = vi.fn(() => {
      throw new Error("offline fetch");
    });
    vi.stubGlobal("fetch", fetch);
    try {
      const report = await runDryGate();
      expect(report.result).toBe("passed");
      expect(report.providers.map((row) => row.provider)).toEqual(["twenty", "hubspot", "attio"]);
      for (const row of report.providers) {
        expect(row.scenarios).toHaveLength(2);
        expect(row.scenarios.map((s) => s.outcome)).toEqual(["created", "found"]);
        for (const scenario of row.scenarios) {
          expect(scenario).toMatchObject({
            noteWrites: 1,
            matchingNotes: 1,
            matchingAssociations: 1,
            previewMatched: true,
            associationWrites: row.provider === "twenty" ? 1 : 0,
          });
        }
        if (row.provider !== "twenty") expect(row.scenarios[1]?.hiddenReadback).toBe(true);
      }
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("the dry CLI neither looks up hosted settings nor uses a provider fetch", {
    timeout: 35_000,
  }, async () => {
    const prelude = `
      process.env = new Proxy(process.env, {
        get(env, key) {
          if (String(key).startsWith("EARSHOT_CRM_LIVE")) throw Error("live environment read");
          return Reflect.get(env, key);
        }
      });
      globalThis.fetch = () => { throw Error("provider fetch"); };
    `;
    const script = new URL("../../scripts/gate/run.ts", import.meta.url);
    const run = await promisify(execFile)(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(prelude)}`,
        "--import",
        "tsx",
        fileURLToPath(script),
        "--dry",
      ],
      { encoding: "utf8", timeout: 30_000 },
    );
    expect(run.stderr).toBe("");
    expect(JSON.parse(run.stdout)).toMatchObject({ mode: "dry", result: "passed" });
  });
});

async function sandbox(
  provider: LiveProvider,
  options: {
    account?: "standard" | "mismatch";
    fixtureName?: string;
    postResponseLost?: boolean;
    hideAssociation?: boolean;
  } = {},
) {
  const isHubspot = provider === "hubspot";
  const crm = isHubspot ? new FakeHubSpot() : new FakeAttio();
  const connection = isHubspot ? hubspot : attio;
  const company = await crm.make({
    object: "company",
    name: options.fixtureName ?? FIXTURE_COMPANY,
  });
  const { id: companyId } = company.ref;
  const { apiBase, accountId } = connection;
  const settings = { token: TOKEN, accountId, companyId };
  let posts = 0;

  const send: typeof fetch = async (input) => {
    if (!(input instanceof Request)) throw new Error("expected request");
    const url = new URL(input.url);
    if (!isHubspot && input.method === "POST" && url.pathname === "/v2/notes") {
      expect(await input.clone().json()).toMatchObject({
        data: { created_at: "2026-11-24T21:15:00.000Z" },
      });
    }
    expect(url.origin).toBe(apiBase);
    expect(input.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(input.redirect).toBe("error");
    if (url.pathname === "/account-info/2026-09/details")
      return Response.json({
        accountType: options.account === "standard" ? "STANDARD" : "DEVELOPER_TEST",
        portalId: options.account === "mismatch" ? "51" : accountId,
      });
    if (url.pathname === "/v2/self")
      return Response.json({
        active: true,
        workspace_id: options.account === "mismatch" ? null : accountId,
        workspace_name: options.account === "standard" ? "Ordinary workspace" : OWNER_WORKSPACE,
      });
    if (url.pathname === "/v2/objects/companies") {
      const schema = await attioAdapter().schema(crm.context());
      const company = schema.associations.find((l) => l.from === "note" && l.to === "company");
      return Response.json({
        data: { api_slug: "companies", id: { workspace_id: accountId, object_id: company?.type } },
      });
    }
    if (input.method === "POST") {
      posts += 1;
      const response = await crm.fetch(input);
      if (options.postResponseLost) throw new Error(TOKEN);
      if (options.hideAssociation) {
        if (crm instanceof FakeHubSpot) crm.hideActivities = true;
        if (crm instanceof FakeAttio) crm.hide = true;
      }
      return response;
    }
    return crm.fetch(input);
  };

  return { settings, send, posts: () => posts };
}

describe("owner-run transport with synthetic responses", () => {
  it("requires explicit local opt-in before reading any credentials", () => {
    const env = {
      get EARSHOT_CRM_LIVE_TOKEN(): string {
        throw new Error(TOKEN);
      },
    };
    expect(() => readLiveSettings("hubspot", env)).toThrow("CRM gate verification failed");
    expect(() =>
      readLiveSettings("hubspot", {
        EARSHOT_CRM_LIVE: "disposable-sandbox-only",
        EARSHOT_CRM_LIVE_TOKEN: TOKEN,
        EARSHOT_CRM_LIVE_ACCOUNT_ID: "42",
        EARSHOT_CRM_LIVE_COMPANY_ID: "42/notes",
      }),
    ).toThrow("CRM gate verification failed");
  });

  it.each(["hubspot", "attio"] as const)(
    "%s sends exactly one scoped mutation and verifies readback",
    async (provider) => {
      const fake = await sandbox(provider);
      const report = await runLiveGate(provider, fake.settings, fake.send);
      expect(report).toEqual({
        version: 1,
        mode: "live",
        provider,
        result: "passed",
        attempts: 1,
        matchingNotes: 1,
        matchingAssociations: 1,
      });
      expect(fake.posts()).toBe(1);
    },
  );

  it.each(["hubspot", "attio"] as const)(
    "%s refuses ordinary accounts, mismatched identity and wrong fixture before writing",
    async (provider) => {
      for (const options of [
        { account: "standard" },
        { account: "mismatch" },
        { fixtureName: "Wrong company" },
      ] as const) {
        const fake = await sandbox(provider, options);
        expect(await runLiveGate(provider, fake.settings, fake.send)).toMatchObject({
          result: "failed",
          attempts: 0,
        });
        expect(fake.posts()).toBe(0);
      }
    },
  );

  it.each(["hubspot", "attio"] as const)(
    "%s leaves a lost acknowledgment or missing association for the owner",
    async (provider) => {
      for (const options of [{ postResponseLost: true }, { hideAssociation: true }]) {
        const fake = await sandbox(provider, options);
        const report = await runLiveGate(provider, fake.settings, fake.send);
        expect(report).toEqual({
          version: 1,
          mode: "live",
          provider,
          result: "inspect_sandbox",
          phase: options.postResponseLost ? "delivery" : "readback",
          attempts: 1,
        });
        expect(fake.posts()).toBe(1);
        expect(JSON.stringify(report)).not.toContain(TOKEN);
      }
    },
  );
});
