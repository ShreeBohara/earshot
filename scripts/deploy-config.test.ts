import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEV_SESSION_TICKET_SECRET } from "../packages/core/src/session-ticket";
import { DEV_AUDIT_SIGNING_KEY, generateAuditSigningKey } from "../packages/keys/src/audit-signing";
import { generateMasterKey } from "../packages/keys/src/vault";
import { prepareDeployment, stageSecrets } from "./deploy-config";
import { parseTarget, readTemplate, renderEdge, renderWeb } from "./render-wrangler";
import { previewUrls, stageNeonPreview } from "./stage-neon-preview";

const production = parseTarget("production");
const preview = parseTarget("pr-93");
const fakePassword = "SYNTHETIC_DB_PASSWORD_DO_NOT_LOG";
const direct = `postgresql://fixture:${fakePassword}@prod.example.test/fictional?sslmode=require`;
const pooled = direct.replace("prod.example.test", "prod-pooler.example.test");
const dev = direct.replace("prod.example.test", "dev.example.test");
const fixtureRoot = fileURLToPath(new URL("..", import.meta.url));

async function env() {
  const audit = await generateAuditSigningKey();
  return {
    CLOUDFLARE_ACCOUNT_ID: "0".repeat(32),
    CLOUDFLARE_API_TOKEN: "SYNTHETIC_CLOUDFLARE_CREDENTIAL",
    CF_WORKERS_SUBDOMAIN: "example",
    NEON_PROJECT_ID: "synthetic-project-123",
    NEON_API_KEY: "SYNTHETIC_NEON_CREDENTIAL",
    DATABASE_URL_DEV_DIRECT: dev,
    DATABASE_URL_PRODUCTION_DIRECT: direct,
    DATABASE_URL_PRODUCTION: pooled,
    BETTER_AUTH_SECRET: "synthetic-auth-material-for-offline-testing",
    EARSHOT_SESSION_TICKET_SECRET: "synthetic-ticket-material-for-offline-testing",
    EARSHOT_AUDIT_SIGNING_KEY: audit.secret,
    EARSHOT_CRM_MASTER_KEY: generateMasterKey(),
    EARSHOT_TWENTY_ORIGINS: "https://twenty.example.test, https://crm.example.test",
    HUBSPOT_USER_CLIENT_ID: "synthetic-client",
    HUBSPOT_USER_CLIENT_SECRET: "SYNTHETIC_HUBSPOT_CREDENTIAL",
    EMAIL_FROM: "Earshot <sign-in@mail.example.test>",
    RESEND_API_KEY: "SYNTHETIC_RESEND_CREDENTIAL",
    EARSHOT_INVITED_EMAILS: "ana@example.test, bob@example.test",
    EARSHOT_VAULT_MASTER_KEY: "LEGACY_VAULT_CANARY",
  };
}

describe("hosted deployment preflight", () => {
  it.each([production, preview])(
    "puts the same audit signer, CRM key and OAuth config on both Workers",
    async (target) => {
      const input = await env();
      const prepared = await prepareDeployment(target, input);
      const host = target.kind === "production" ? "earshot-web" : "earshot-web-pr-93";
      expect(prepared.edge).toMatchObject({
        EARSHOT_AUDIT_SIGNING_KEY: input.EARSHOT_AUDIT_SIGNING_KEY,
        EARSHOT_CRM_MASTER_KEY: input.EARSHOT_CRM_MASTER_KEY,
        EARSHOT_SESSION_TICKET_SECRET: input.EARSHOT_SESSION_TICKET_SECRET,
        HUBSPOT_USER_CLIENT_ID: input.HUBSPOT_USER_CLIENT_ID,
        HUBSPOT_USER_CLIENT_SECRET: input.HUBSPOT_USER_CLIENT_SECRET,
        HUBSPOT_USER_REDIRECT_URI: `https://${host}.example.workers.dev/api/crm/hubspot/callback`,
      });
      expect(prepared.web).toMatchObject(prepared.edge);
      expect(prepared.edge).not.toHaveProperty("BETTER_AUTH_SECRET");
      expect(prepared.web).toHaveProperty("BETTER_AUTH_SECRET", input.BETTER_AUTH_SECRET);
      expect(prepared.edge).not.toHaveProperty("EARSHOT_INVITED_EMAILS");
      expect(prepared.web).toHaveProperty("EARSHOT_INVITED_EMAILS", input.EARSHOT_INVITED_EMAILS);
      for (const bindings of [prepared.web, prepared.edge]) {
        expect(bindings).not.toHaveProperty("EARSHOT_VAULT_MASTER_KEY");
        expect(bindings).not.toHaveProperty("CLOUDFLARE_API_TOKEN");
        expect(bindings).not.toHaveProperty("NEON_API_KEY");
        if (target.kind === "production") expect(bindings.DATABASE_URL).toBe(pooled);
        else expect(bindings).not.toHaveProperty("DATABASE_URL");
      }
      const edge = renderEdge(
        readTemplate(`${fixtureRoot}apps/edge/wrangler.jsonc`),
        target,
        "abc1234",
        prepared,
      );
      const web = renderWeb(
        readTemplate(`${fixtureRoot}apps/web/wrangler.jsonc`),
        target,
        "abc1234",
        prepared,
      );
      for (const worker of [web, edge]) {
        expect(worker.vars?.EARSHOT_TWENTY_ORIGINS).toBe(
          "https://twenty.example.test,https://crm.example.test",
        );
        expect(worker.vars).not.toHaveProperty("EARSHOT_CRM_MASTER_KEY");
        expect(worker.vars).not.toHaveProperty("EARSHOT_AUDIT_SIGNING_KEY");
        expect(JSON.stringify(worker)).not.toContain(input.HUBSPOT_USER_CLIENT_SECRET);
        expect(JSON.stringify(worker)).not.toContain("ana@example.test");
      }
    },
  );

  it("actively disables Twenty with an empty allowlist and leaves optional auth unconfigured", async () => {
    const prepared = await prepareDeployment(preview, {
      ...(await env()),
      EARSHOT_TWENTY_ORIGINS: "",
      HUBSPOT_USER_CLIENT_ID: "",
      HUBSPOT_USER_CLIENT_SECRET: "",
      EMAIL_FROM: "",
      RESEND_API_KEY: "",
      EARSHOT_INVITED_EMAILS: "",
    });
    expect(prepared.twentyOrigins).toBe("");
    for (const name of ["HUBSPOT_USER_CLIENT_SECRET", "RESEND_API_KEY", "EARSHOT_INVITED_EMAILS"]) {
      expect(prepared.web).not.toHaveProperty(name);
    }
    const template = {
      name: "edge",
      vars: { EARSHOT_TWENTY_ORIGINS: "https://old.example.test" },
      queues: {
        producers: [
          { binding: "FLUSH", queue: "a" },
          { binding: "FLUSH_DLQ", queue: "b" },
        ],
        consumers: [{ queue: "a" }],
      },
      workflows: [{ binding: "SYNC", name: "workflow", class_name: "SyncWorkflow" }],
    };
    expect(renderEdge(template, preview, "abc1234", prepared).vars?.EARSHOT_TWENTY_ORIGINS).toBe(
      "",
    );
  });

  it.each([
    ["EARSHOT_AUDIT_SIGNING_KEY", DEV_AUDIT_SIGNING_KEY],
    ["EARSHOT_CRM_MASTER_KEY", "BAD_CANARY"],
    ["EARSHOT_SESSION_TICKET_SECRET", DEV_SESSION_TICKET_SECRET],
    ["BETTER_AUTH_SECRET", "short"],
    ["CF_WORKERS_SUBDOMAIN", "credentials@opaque.invalid"],
    ["CLOUDFLARE_API_TOKEN", ""],
    ["HUBSPOT_USER_CLIENT_SECRET", ""],
    ["EARSHOT_TWENTY_ORIGINS", "http://127.0.0.1:3000"],
    ["EARSHOT_TWENTY_ORIGINS", "https://BAD_CANARY@crm.example.test"],
    ["DATABASE_URL_PRODUCTION", direct.replace("prod.example.test", "other.example.test")],
    ["DATABASE_URL_PRODUCTION", `${pooled}&sslmode=disable`],
    ["DATABASE_URL_DEV_DIRECT", direct],
    ["DATABASE_URL_DEV_DIRECT", pooled],
    ["DATABASE_URL_DEV_DIRECT", "BAD_CANARY"],
    ["DATABASE_URL_PRODUCTION_DIRECT", pooled],
    ["RESEND_API_KEY", ""],
    ["EARSHOT_INVITED_EMAILS", ""],
    ["EARSHOT_INVITED_EMAILS", " ,; "],
    ["EARSHOT_INVITED_EMAILS", "ana@example.test, BAD_CANARY"],
    ["EARSHOT_INVITED_EMAILS", "ana@example..test"],
    ["EARSHOT_INVITED_EMAILS", "*"], // the beta is invite-only
    ["EARSHOT_INVITED_EMAILS", "ana@example.test, *"],
    ["EARSHOT_INVITED_EMAILS", `${"a".repeat(5_000)}@example.test`],
  ])("fails closed for malformed %s with a fixed error", async (field, value) => {
    const report = await prepareDeployment(production, { ...(await env()), [field]: value }).then(
      () => "passed",
      (error: Error) => error.message,
    );
    expect(report).toBe(`Invalid or missing deployment setting: ${field}`);
  });

  it.each([undefined, "", " "])(
    "deploys production without a practice database (%j)",
    async (value) => {
      const prepared = await prepareDeployment(production, {
        ...(await env()),
        DATABASE_URL_DEV_DIRECT: value,
      });
      for (const worker of [prepared.web, prepared.edge]) expect(worker.DATABASE_URL).toBe(pooled);
    },
  );

  it("refuses a production that nobody could sign in to, and accepts any one way in", async () => {
    const { EMAIL_FROM, RESEND_API_KEY, ...none } = await env();
    await expect(prepareDeployment(production, none)).rejects.toThrow(
      /^Invalid or missing deployment setting: a way to sign in /,
    );
    for (const method of [
      { EMAIL_FROM, RESEND_API_KEY },
      { GITHUB_CLIENT_ID: "synthetic-github", GITHUB_CLIENT_SECRET: "SYNTHETIC_GITHUB" },
      { GOOGLE_CLIENT_ID: "synthetic-google", GOOGLE_CLIENT_SECRET: "SYNTHETIC_GOOGLE" },
    ]) {
      const { web } = await prepareDeployment(production, { ...none, ...method });
      expect(web).toMatchObject(method);
    }
  });

  it("holds a preview's list to the same rules when it has one", async () => {
    const report = await prepareDeployment(preview, {
      ...(await env()),
      EARSHOT_INVITED_EMAILS: "*",
    }).then(
      () => "passed",
      (error: Error) => error.message,
    );
    expect(report).toBe("Invalid or missing deployment setting: EARSHOT_INVITED_EMAILS");
  });

  it("accepts retired public keys and refuses a pasted private key or duplicate active kid", async () => {
    const material = await env();
    const retired = await generateAuditSigningKey();
    const settings = await prepareDeployment(preview, {
      ...material,
      EARSHOT_AUDIT_RETIRED_KEYS: `[${retired.publicJwk}]`,
    });
    expect(settings.web.EARSHOT_AUDIT_RETIRED_KEYS).toBe(`[${retired.publicJwk}]`);
    expect(settings.edge).not.toHaveProperty("EARSHOT_AUDIT_RETIRED_KEYS");
    const { d: _privatePart, ...activePublic } = JSON.parse(material.EARSHOT_AUDIT_SIGNING_KEY);
    for (const key of [retired.secret, JSON.stringify(activePublic)]) {
      await expect(
        prepareDeployment(preview, { ...material, EARSHOT_AUDIT_RETIRED_KEYS: `[${key}]` }),
      ).rejects.toThrow(/^Invalid or missing deployment setting: EARSHOT_AUDIT_RETIRED_KEYS$/);
    }
  });
});

function privateDirectory(): { root: string; state: string } {
  const root = mkdtempSync(join(tmpdir(), "earshot-deploy-test-"));
  chmodSync(root, 0o700);
  return { root, state: join(root, "state") };
}

describe("the pinned Neon action's private output file", () => {
  it("reads inline and multiline command records, without forwarding unrelated values", () => {
    const fields = `created=true\r\ndb_url<<ghadelimiter_direct\r\n${direct}\r\nghadelimiter_direct\r\npassword<<ghadelimiter_password\r\nIGNORE\r\nTHIS\r\nghadelimiter_password\r\ndb_url_pooled=${pooled}\r\n`;
    expect(previewUrls(fields)).toEqual({ direct, pooled });
    expect(() => previewUrls(`${fields}db_url=duplicate`)).toThrow("private Neon database outputs");
  });

  it("stages both Worker files mode 0600, retains the direct URL only for migration and deletes raw action output", async () => {
    const { root, state } = privateDirectory();
    try {
      const prepared = await prepareDeployment(preview, await env());
      stageSecrets(state, prepared);
      const raw = join(state, "neon-output");
      writeFileSync(raw, `db_url=${direct}\ndb_url_pooled=${pooled}\npassword=UNUSED_CANARY\n`, {
        mode: 0o600,
      });
      stageNeonPreview(state);
      expect(existsSync(raw)).toBe(false);
      expect(statSync(state).mode & 0o777).toBe(0o700);
      for (const file of ["edge.json", "web.json", "preview-direct"]) {
        expect(statSync(join(state, file)).mode & 0o777).toBe(0o600);
      }
      expect(readFileSync(join(state, "preview-direct"), "utf8")).toBe(direct);
      for (const file of ["edge.json", "web.json"]) {
        const worker = readFileSync(join(state, file), "utf8");
        expect(JSON.parse(worker).DATABASE_URL).toBe(pooled);
        expect(worker).not.toContain("UNUSED_CANARY");
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    "password<<delimiter\nUNTERMINATED_CANARY",
    `db_url=${direct}\ndb_url_pooled=${dev}\n`,
    `db_url<<d\n${direct}\nINJECTED_LINE\nd\ndb_url_pooled=${pooled}\n`,
  ])("cleans malformed or cross-wired output before a Worker can use it", async (input) => {
    const { root, state } = privateDirectory();
    try {
      const prepared = await prepareDeployment(preview, await env());
      stageSecrets(state, prepared);
      const raw = join(state, "neon-output");
      writeFileSync(raw, input, { mode: 0o600 });
      expect(() => stageNeonPreview(state)).toThrow(
        /^Invalid or missing deployment setting: (private Neon|preview database)/,
      );
      expect(existsSync(raw)).toBe(false);
      expect(existsSync(join(state, "preview-direct"))).toBe(false);
      expect(JSON.parse(readFileSync(join(state, "edge.json"), "utf8"))).not.toHaveProperty(
        "DATABASE_URL",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
