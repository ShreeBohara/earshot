// The commitment ledger's pure parts (Phase 7 WP4, docs/adr/0059): the rep's calendar days, the
// tabs and groups and their order, the kept rate's window, what a change shows before the server
// answers, the words, and the keys.
import { describe, expect, it } from "vitest";
import { applyChange, inverseOf } from "@/lib/commitments/change";
import { changedLine, clip, dueWords, percentWords, rateDetail } from "@/lib/commitments/copy";
import { addDays, dayIn, daysBetween, isDay } from "@/lib/commitments/day";
import {
  groupLedger,
  groupOf,
  inTab,
  isOverdue,
  openInOrder,
  tabFrom,
  weekEnd,
} from "@/lib/commitments/groups";
import { ledgerKeyAction } from "@/lib/commitments/keys";
import { adjustRates, inRateWindow, rateOf } from "@/lib/commitments/rates";
import type { KeptRates, LedgerCommitment } from "@/lib/commitments/types";

const TODAY = "2026-12-19";

let next = 0;
function row(fields: Partial<LedgerCommitment> = {}): LedgerCommitment {
  next += 1;
  return {
    id: `00000000-0000-7000-8000-${String(next).padStart(12, "0")}`,
    proposalId: `00000000-0000-7000-8000-${String(1000 + next).padStart(12, "0")}`,
    text: `Promise ${next}`,
    counterpart: null,
    dueDate: null,
    owner: "rep",
    ownerSource: "said",
    status: "open",
    backed: true,
    statusChangedAt: null,
    saidAt: "2026-12-01T12:00:00.000Z",
    account: null,
    heard: null,
    session: { sessionId: "s", startedAt: "2026-12-01T12:00:00.000Z", endedAt: null },
    ...fields,
  };
}

const key = (k: string, more: Partial<Parameters<typeof ledgerKeyAction>[0]> = {}) =>
  ledgerKeyAction({
    key: k,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    repeat: false,
    target: null,
    ...more,
  });

describe("calendar days", () => {
  it("reads only real YYYY-MM-DD days", () => {
    expect(isDay("2026-12-19")).toBe(true);
    expect(isDay("2028-02-29")).toBe(true);
    expect(isDay("2026-02-29")).toBe(false);
    expect(isDay("2026-13-01")).toBe(false);
    expect(isDay("2026-12-1")).toBe(false);
    expect(isDay("2026-12-19T00:00:00Z")).toBe(false);
    expect(isDay(null)).toBe(false);
  });

  it("adds and counts days across months, years, and daylight saving", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-03-07", 2)).toBe("2026-03-09");
    expect(daysBetween("2026-12-19", "2026-12-25")).toBe(6);
    expect(daysBetween("2026-12-19", "2026-12-04")).toBe(-15);
    expect(daysBetween("2026-10-31", "2026-11-02")).toBe(2);
  });

  it("finds the day an instant falls on in the rep's time zone", () => {
    const late = new Date("2026-12-19T03:30:00.000Z");
    expect(dayIn(late, "UTC")).toBe("2026-12-19");
    expect(dayIn(late, "America/Los_Angeles")).toBe("2026-12-18");
    expect(dayIn(late, "Asia/Tokyo")).toBe("2026-12-19");
    expect(dayIn(new Date("2026-12-19T23:30:00.000Z"), "Pacific/Auckland")).toBe("2026-12-20");
  });
});

describe("tabs and groups", () => {
  it("opens Mine unless the address names another tab", () => {
    expect(tabFrom("theirs")).toBe("theirs");
    expect(tabFrom("all")).toBe("all");
    expect(tabFrom("mine")).toBe("mine");
    expect(tabFrom("THEIRS")).toBe("mine");
    expect(tabFrom(null)).toBe("mine");
    expect(inTab("mine", "rep")).toBe(true);
    expect(inTab("mine", "prospect")).toBe(false);
    expect(inTab("theirs", "prospect")).toBe(true);
    expect(inTab("all", "prospect")).toBe(true);
  });

  it("groups by the rep's day: overdue before today, this week through six days on, then later", () => {
    expect(weekEnd(TODAY)).toBe("2026-12-25");
    expect(groupOf({ status: "open", dueDate: "2026-12-18" }, TODAY)).toBe("overdue");
    expect(groupOf({ status: "open", dueDate: TODAY }, TODAY)).toBe("thisWeek");
    expect(groupOf({ status: "open", dueDate: "2026-12-25" }, TODAY)).toBe("thisWeek");
    expect(groupOf({ status: "open", dueDate: "2026-12-26" }, TODAY)).toBe("later");
    expect(groupOf({ status: "open", dueDate: null }, TODAY)).toBe("noDate");
    for (const status of ["kept", "missed", "cancelled"] as const) {
      expect(groupOf({ status, dueDate: "2026-12-01" }, TODAY)).toBe("done");
    }
    expect(isOverdue({ status: "kept", dueDate: "2026-12-01" }, TODAY)).toBe(false);
  });

  it("orders each group: most overdue and soonest first, newest said, latest done", () => {
    const old = row({ dueDate: "2026-12-01" });
    const recent = row({ dueDate: "2026-12-18" });
    const soon = row({ dueDate: "2026-12-20" });
    const sooner = row({ dueDate: TODAY });
    const undatedOld = row({ saidAt: "2026-11-01T00:00:00.000Z" });
    const undatedNew = row({ saidAt: "2026-12-10T00:00:00.000Z" });
    const doneFirst = row({ status: "kept", statusChangedAt: "2026-12-02T00:00:00.000Z" });
    const doneLast = row({ status: "missed", statusChangedAt: "2026-12-12T00:00:00.000Z" });
    const theirs = row({ owner: "prospect", dueDate: "2026-12-02" });
    const groups = groupLedger(
      [soon, old, undatedOld, doneFirst, recent, undatedNew, sooner, doneLast, theirs],
      TODAY,
      "mine",
    );
    expect(groups.overdue).toEqual([old, recent]);
    expect(groups.thisWeek).toEqual([sooner, soon]);
    expect(groups.later).toEqual([]);
    expect(groups.noDate).toEqual([undatedNew, undatedOld]);
    expect(groups.done).toEqual([doneLast, doneFirst]);
    expect(groupLedger([theirs, old], TODAY, "theirs").overdue).toEqual([theirs]);
    expect(groupLedger([theirs, old], TODAY, "all").overdue).toEqual([old, theirs]);
  });

  it("lists an account's open ones, both sides, overdue first", () => {
    const later = row({ dueDate: "2027-01-10" });
    const overdue = row({ owner: "prospect", dueDate: "2026-12-10" });
    const undated = row({});
    const done = row({ status: "kept", dueDate: "2026-12-01" });
    expect(openInOrder([undated, later, done, overdue], TODAY)).toEqual([overdue, later, undated]);
  });
});

describe("the kept rate", () => {
  it("counts the due dates in the last 90 days, today included", () => {
    expect(inRateWindow(TODAY, TODAY)).toBe(true);
    expect(inRateWindow(addDays(TODAY, -89), TODAY)).toBe(true);
    expect(inRateWindow(addDays(TODAY, -90), TODAY)).toBe(false);
    expect(inRateWindow(addDays(TODAY, 1), TODAY)).toBe(false);
    expect(inRateWindow(null, TODAY)).toBe(false);
  });

  it("shows a rate from three kept or missed", () => {
    expect(rateOf(1, 1)).toEqual({ kept: 1, missed: 1, rate: null });
    expect(rateOf(2, 1)).toEqual({ kept: 2, missed: 1, rate: 2 / 3 });
  });

  it("moves a changed row's count from its old state to its new one", () => {
    const rates: KeptRates = { rep: rateOf(2, 0), prospect: rateOf(0, 0) };
    const open = row({ dueDate: "2026-12-10" });
    const missed = { ...open, status: "missed" as const };
    expect(adjustRates(rates, open, missed, TODAY).rep).toEqual(rateOf(2, 1));
    const kept = { ...open, status: "kept" as const };
    const movedToTheirs = { ...kept, owner: "prospect" as const };
    const after = adjustRates(
      { rep: rateOf(3, 0), prospect: rateOf(0, 0) },
      kept,
      movedToTheirs,
      TODAY,
    );
    expect(after).toEqual({ rep: rateOf(2, 0), prospect: rateOf(1, 0) });
    const outside = row({ dueDate: "2026-01-01" });
    expect(adjustRates(rates, outside, { ...outside, status: "kept" }, TODAY)).toEqual(rates);
  });
});

describe("a change before the server answers", () => {
  it("sets the status and when it changed, and does nothing when it already says so", () => {
    const open = row();
    const kept = applyChange(open, { status: "kept" }, "2026-12-19T15:00:00.000Z");
    expect(kept).toMatchObject({ status: "kept", statusChangedAt: "2026-12-19T15:00:00.000Z" });
    expect(applyChange(kept, { status: "kept" }, "later")).toBe(kept);
    expect(inverseOf({ status: "kept" }, open)).toEqual({ status: "open" });
  });

  it("sets the owner, confirms an assumed one, and undoes only a move", () => {
    const assumed = row({ ownerSource: "assumed" });
    const confirmed = applyChange(assumed, { owner: "rep" }, "now");
    expect(confirmed).toMatchObject({ owner: "rep", ownerSource: "set" });
    expect(applyChange(confirmed, { owner: "rep" }, "now")).toBe(confirmed);
    expect(inverseOf({ owner: "rep" }, assumed)).toBeNull();
    const moved = applyChange(assumed, { owner: "prospect" }, "now");
    expect(moved).toMatchObject({ owner: "prospect", ownerSource: "set" });
    expect(inverseOf({ owner: "prospect" }, assumed)).toEqual({ owner: "rep" });
  });
});

describe("words", () => {
  it("says when a commitment is due, absolute and from today", () => {
    expect(dueWords(TODAY, TODAY)).toEqual({ absolute: "Sat, Dec 19", relative: "today" });
    expect(dueWords("2026-12-20", TODAY).relative).toBe("tomorrow");
    expect(dueWords("2026-12-18", TODAY).relative).toBe("yesterday");
    expect(dueWords("2026-12-23", TODAY)).toEqual({
      absolute: "Wed, Dec 23",
      relative: "in 4 days",
    });
    expect(dueWords("2026-12-04", TODAY).relative).toBe("15 days ago");
    expect(dueWords("2027-02-01", TODAY).absolute).toBe("Mon, Feb 1, 2027");
  });

  it("names the change and the promise in one message", () => {
    const text = "Send Bryan Reilly the order form for signature";
    expect(changedLine({ status: "kept" }, { owner: "rep" }, text)).toBe(`Marked kept: ${text}`);
    expect(changedLine({ status: "open" }, { owner: "rep" }, text)).toBe(`Reopened: ${text}`);
    expect(changedLine({ owner: "prospect" }, { owner: "rep" }, text)).toBe(
      `Moved to Theirs: ${text}`,
    );
    expect(changedLine({ owner: "rep" }, { owner: "rep" }, text)).toBe(
      `Confirmed as yours: ${text}`,
    );
    expect(clip("x".repeat(100))).toHaveLength(80);
    expect(clip("x".repeat(100)).endsWith("…")).toBe(true);
  });

  it("says a rate, or what it still needs", () => {
    expect(percentWords(rateOf(2, 1))).toBe("67%");
    expect(percentWords(rateOf(1, 1))).toBeNull();
    expect(rateDetail(rateOf(2, 1))).toBe("2 of 3 kept, due in the last 90 days.");
    expect(rateDetail(rateOf(0, 0))).toBe("It needs 3 kept or missed, due in the last 90 days.");
    expect(rateDetail(rateOf(1, 1))).toBe(
      "2 of the 3 kept or missed it needs, due in the last 90 days.",
    );
  });
});

describe("keys", () => {
  it("moves with j and k, marks with x and m, and undoes with u", () => {
    expect(key("j")).toEqual({ kind: "move", step: 1 });
    expect(key("K")).toEqual({ kind: "move", step: -1 });
    expect(key("x")).toEqual({ kind: "status", status: "kept" });
    expect(key("m")).toEqual({ kind: "status", status: "missed" });
    expect(key("u")).toEqual({ kind: "undo" });
    expect(key("a")).toBeNull();
  });

  it("leaves modified keys, held keys, composing, and text fields alone", () => {
    expect(key("x", { metaKey: true })).toBeNull();
    expect(key("x", { ctrlKey: true })).toBeNull();
    expect(key("x", { repeat: true })).toBeNull();
    expect(key("j", { repeat: true })).toEqual({ kind: "move", step: 1 });
    expect(key("x", { isComposing: true })).toBeNull();
    expect(key("x", { target: { tagName: "INPUT", type: "text" } })).toBeNull();
    expect(key("x", { target: { tagName: "BUTTON" } })).toEqual({ kind: "status", status: "kept" });
  });
});
