// The commitment ledger's read model (Phase 7 WP4, docs/adr/0059), for real on PGlite with every
// migration: accounts.v1's debriefs as "Load sample account histories" loads them, with some of
// their commitments accepted, read by /commitments and the account page inside the viewer's tenant
// transaction. Each row has its account by ADR 0058's records and the rep's words; `?account=`
// narrows to an account's records; today is the rep's; and another workspace sees none of it.
import { readFileSync } from "node:fs";
import { uuidv7 } from "@earshot/core";
import {
  appendEvents,
  importSessionLog,
  loadDemoCrm,
  readEvents,
  rebuildProjections,
  schema,
  type TenantContext,
  updateCommitment,
  withTenant,
} from "@earshot/db";
import { AccountsManifest } from "@earshot/evals/accounts";
import { reviewV2 } from "@earshot/events/testing";
import type { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { MagicLinkMessage } from "@/lib/auth/email";
import type { Auth } from "@/lib/auth/server";
import { loadViewer, type Viewer } from "@/lib/auth/viewer-core";
import { loadAccountCommitments, loadLedger, repTimeZone } from "@/lib/commitments/load";
import { findInRepo } from "@/lib/repo-path";
import {
  cloneDb,
  memoryLogger,
  migratedTemplate,
  signInByMagicLink,
  type TestDb,
  testAuth,
  withCookie,
} from "./support/harness";

const { commitments, crmEntities, proposals, sessions } = schema;
const SET = "packages/evals/accounts/accounts.v1";
const read = (name: string) => readFileSync(findInRepo(`${SET}/${name}`), "utf8");
const manifest = AccountsManifest.parse(JSON.parse(read("manifest.json")));
const NOW = new Date("2026-12-19T15:00:00.000Z");

let template: PGlite;
let db: TestDb;
let auth: Auth;
let outbox: MagicLinkMessage[];

beforeAll(async () => {
  template = await migratedTemplate();
});

beforeEach(async () => {
  db = await cloneDb(template);
  outbox = [];
  auth = testAuth({ db, outbox, log: memoryLogger() });
});

afterEach(async () => {
  await db.$client.close();
});

async function signIn(email: string): Promise<Viewer> {
  const { cookie } = await signInByMagicLink(auth, outbox, email);
  const viewer = await loadViewer({ auth, db, headers: withCookie(cookie) });
  if (!viewer) throw new Error("sign-in produced no viewer");
  return viewer;
}

const tenantOf = (viewer: Viewer): TenantContext => ({
  userId: viewer.user.id,
  workspaceId: viewer.workspaceId,
});
const ledgerViewer = (viewer: Viewer) => ({
  userId: viewer.user.id,
  workspaceId: viewer.workspaceId,
});

/** The demo CRM and accounts.v1, as "Load sample account histories" loads them. */
async function loadHistories(viewer: Viewer): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  await withTenant(db, tenantOf(viewer), async (tx) => {
    await loadDemoCrm(tx);
    for (const session of manifest.sessions) {
      const imported = await importSessionLog(tx, read(session.file), {
        mapDemoIds: true,
        focusEntityId: session.focusEntityId,
        now: NOW,
      });
      ids.set(session.script, imported.sessionId);
    }
  });
  return ids;
}

/** The rep accepts each of a debrief's commitments, as the inbox does. */
async function acceptCommitments(viewer: Viewer, sessionId: string): Promise<void> {
  await withTenant(db, tenantOf(viewer), async (tx) => {
    const found = await tx
      .select({ id: proposals.id })
      .from(proposals)
      .where(and(eq(proposals.sessionId, sessionId), eq(proposals.type, "commitment")));
    if (found.length === 0) throw new Error(`no commitment in ${sessionId}`);
    const events = await readEvents(tx, sessionId);
    let seq = events.at(-1)?.seq ?? 0;
    for (const [index, proposal] of found.entries()) {
      const review = reviewV2(index + 1, "approved", {
        proposalId: proposal.id,
        reviewId: uuidv7(),
      });
      await appendEvents(tx, sessionId, seq, [
        { id: uuidv7(), ts: "2026-12-19T10:00:00.000Z", ...review },
      ]);
      seq += 1;
    }
    await rebuildProjections(tx, sessionId);
  });
}

/** A demo record's id in the viewer's workspace, by its dataset id. */
async function recordId(viewer: Viewer, datasetId: string): Promise<string> {
  const [row] = await withTenant(db, tenantOf(viewer), (tx) =>
    tx
      .select({ id: crmEntities.id })
      .from(crmEntities)
      .where(eq(crmEntities.externalId, `demo:${datasetId}`)),
  );
  if (!row) throw new Error(`no record ${datasetId}`);
  return row.id;
}

describe("the commitment ledger's read model", () => {
  it("reads the viewer's accepted commitments with their accounts, words, and debriefs", async () => {
    const viewer = await signIn("dana@earshot.example");
    const ids = await loadHistories(viewer);
    for (const script of ["d004", "d009", "d105", "d178"]) {
      await acceptCommitments(viewer, ids.get(script) as string);
    }
    const ledger = await withTenant(db, tenantOf(viewer), (tx) =>
      loadLedger(tx, ledgerViewer(viewer), { now: NOW }),
    );
    expect(ledger.today).toBe("2026-12-19");
    expect(ledger.timeZone).toBe("UTC");
    expect(ledger.account).toBeNull();
    expect(ledger.accountMissing).toBe(false);
    expect(ledger.truncated).toBe(false);
    const byText = new Map(ledger.commitments.map((row) => [row.text, row]));
    expect([...byText.keys()].sort()).toEqual([
      "Send Acmi Dynamics the updated pricing",
      "Send Bryan Reilly the order form for signature",
      "Send Eric Nilsson the renewal terms",
      "Send Summit Ridge Medical the HIPAA addendum",
      "Send the reference architecture",
    ]);

    // A contact's account is the company it names; a company is its own; a new record has none.
    const bryan = byText.get("Send Bryan Reilly the order form for signature");
    expect(bryan).toMatchObject({
      owner: "rep",
      ownerSource: "said",
      status: "open",
      backed: true,
      dueDate: "2026-12-04",
      counterpart: "Bryan Reilly",
      account: { id: await recordId(viewer, "co_027"), name: "Globelex Systems" },
      session: { sessionId: ids.get("d004") },
    });
    const turn = "I promised Bryan Reilly we'd send the order form for signature by December 4th.";
    expect(bryan?.heard?.turn).toBe(turn);
    const [start, end] = bryan?.heard?.span ?? [0, 0];
    expect(turn.slice(start, end).length).toBeGreaterThan(0);
    expect(byText.get("Send the reference architecture")?.account?.name).toBe("Acme Dynamics");
    expect(byText.get("Send Summit Ridge Medical the HIPAA addendum")?.account).toBeNull();
    // The linker asked which Eric Nilsson; accepted without choosing, it names no record yet.
    expect(byText.get("Send Eric Nilsson the renewal terms")?.account).toBeNull();

    // Newest said first.
    const said = ledger.commitments.map((row) => row.saidAt);
    expect(said).toEqual([...said].sort().reverse());
  });

  it("narrows to an account's records, and says when `?account=` names none", async () => {
    const viewer = await signIn("dana@earshot.example");
    const ids = await loadHistories(viewer);
    for (const script of ["d004", "d105", "d178"]) {
      await acceptCommitments(viewer, ids.get(script) as string);
    }
    const acme = await recordId(viewer, "co_011");
    const filtered = await withTenant(db, tenantOf(viewer), (tx) =>
      loadLedger(tx, ledgerViewer(viewer), { now: NOW, account: acme.toUpperCase() }),
    );
    expect(filtered.account).toEqual({ id: acme, name: "Acme Dynamics" });
    expect(filtered.commitments.map((row) => row.text).sort()).toEqual([
      "Send Acmi Dynamics the updated pricing",
      "Send the reference architecture",
    ]);
    // A contact's record counts toward its company's account too: Bryan Reilly's Globelex.
    const globelex = await recordId(viewer, "co_027");
    const viaContact = await withTenant(db, tenantOf(viewer), (tx) =>
      loadLedger(tx, ledgerViewer(viewer), { now: NOW, account: globelex }),
    );
    expect(viaContact.commitments.map((row) => row.text)).toEqual([
      "Send Bryan Reilly the order form for signature",
    ]);

    for (const account of [uuidv7(), "not-a-uuid"]) {
      const missing = await withTenant(db, tenantOf(viewer), (tx) =>
        loadLedger(tx, ledgerViewer(viewer), { now: NOW, account }),
      );
      expect(missing.accountMissing).toBe(true);
      expect(missing.account).toBeNull();
      expect(missing.commitments).toHaveLength(4);
    }
  });

  it("lists an account page's open commitments overdue first, and keeps the rep's status", async () => {
    const viewer = await signIn("dana@earshot.example");
    const ids = await loadHistories(viewer);
    for (const script of ["d105", "d178"]) {
      await acceptCommitments(viewer, ids.get(script) as string);
    }
    const acme = await recordId(viewer, "co_011");
    const view = await withTenant(db, tenantOf(viewer), (tx) =>
      loadAccountCommitments(tx, ledgerViewer(viewer), acme, { now: NOW }),
    );
    expect(view?.today).toBe("2026-12-19");
    expect(view?.open.map((row) => [row.text, row.dueDate])).toEqual([
      ["Send Acmi Dynamics the updated pricing", "2026-11-20"],
      ["Send the reference architecture", "2027-01-31"],
    ]);

    const pricing = view?.open[0]?.id as string;
    await withTenant(db, tenantOf(viewer), (tx) =>
      updateCommitment(tx, {
        id: pricing,
        userId: viewer.user.id,
        change: { status: "kept" },
        now: NOW,
      }),
    );
    const after = await withTenant(db, tenantOf(viewer), async (tx) => ({
      account: await loadAccountCommitments(tx, ledgerViewer(viewer), acme, { now: NOW }),
      ledger: await loadLedger(tx, ledgerViewer(viewer), { now: NOW }),
    }));
    expect(after.account?.open.map((row) => row.text)).toEqual(["Send the reference architecture"]);
    const kept = after.ledger.commitments.find((row) => row.id === pricing);
    expect(kept).toMatchObject({ status: "kept", statusChangedAt: NOW.toISOString() });
    // Due 2026-11-20, inside the last 90 days: one kept, not yet enough for a rate.
    expect(after.ledger.rates.rep).toEqual({ kept: 1, missed: 0, rate: null });

    expect(
      await withTenant(db, tenantOf(viewer), (tx) =>
        loadAccountCommitments(tx, ledgerViewer(viewer), uuidv7(), { now: NOW }),
      ),
    ).toBeNull();
  });

  it("counts today in the rep's time zone: their latest debrief's, else UTC", async () => {
    const viewer = await signIn("dana@earshot.example");
    const ids = await loadHistories(viewer);
    const lateUtc = new Date("2026-12-19T05:00:00.000Z");
    const zoneless = await withTenant(db, tenantOf(viewer), async (tx) => ({
      zone: await repTimeZone(tx, ledgerViewer(viewer)),
      ledger: await loadLedger(tx, ledgerViewer(viewer), { now: lateUtc }),
    }));
    expect(zoneless).toMatchObject({ zone: "UTC", ledger: { today: "2026-12-19" } });

    await withTenant(db, tenantOf(viewer), async (tx) => {
      await tx
        .update(sessions)
        .set({ timeZone: "Europe/Berlin" })
        .where(eq(sessions.id, ids.get("d004") as string));
      await tx
        .update(sessions)
        .set({ timeZone: "America/Los_Angeles" })
        .where(eq(sessions.id, ids.get("d178") as string));
    });
    const zoned = await withTenant(db, tenantOf(viewer), (tx) =>
      loadLedger(tx, ledgerViewer(viewer), { now: lateUtc }),
    );
    // d178 (December 29) is later than d004 (November 20): Los Angeles, where it's still the 18th.
    expect(zoned).toMatchObject({ timeZone: "America/Los_Angeles", today: "2026-12-18" });
  });

  it("shows another workspace, and another member of the same one, none of it", async () => {
    const dana = await signIn("dana@earshot.example");
    const ids = await loadHistories(dana);
    await acceptCommitments(dana, ids.get("d004") as string);
    const erin = await signIn("erin@earshot.example");
    const theirs = await withTenant(db, tenantOf(erin), (tx) =>
      loadLedger(tx, ledgerViewer(erin), { now: NOW }),
    );
    expect(theirs.commitments).toEqual([]);
    expect(theirs.rates.rep).toEqual({ kept: 0, missed: 0, rate: null });

    // Dana's commitment exists, but under another user of Dana's workspace it isn't theirs.
    const stranger = { userId: erin.user.id, workspaceId: dana.workspaceId };
    const rows = await withTenant(db, tenantOf(dana), (tx) =>
      tx.select({ id: commitments.id }).from(commitments),
    );
    expect(rows).toHaveLength(1);
    const seen = await withTenant(db, tenantOf(dana), (tx) =>
      loadLedger(tx, stranger, { now: NOW }),
    );
    expect(seen.commitments).toEqual([]);
  });
});
