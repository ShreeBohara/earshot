// Fixtures for the commitment ledger's stories (Phase 7 WP4): promises from the sample account
// histories' debriefs, on Saturday, December 19, 2026, in each state the ledger shows. Stories
// only: nothing in the app imports this.
import type { CommitmentRouteResponse } from "@earshot/core";
import type { CommitmentChange } from "@/lib/commitments/client";
import type {
  AccountCommitmentsView,
  HeardWords,
  KeptRates,
  Ledger,
  LedgerCommitment,
} from "@/lib/commitments/types";

const id = (n: number) => `01a1c6e2-0000-7000-8000-${String(n).padStart(12, "0")}`;

export const TODAY = "2026-12-19";

const ACME = { id: id(11), name: "Acme Dynamics" };
const KNIGHT = { id: id(23), name: "Knight Logistics" };
const GLOBALEX = { id: id(31), name: "Globalex Systems" };
const SUMMIT = { id: id(45), name: "Summit Ridge Medical" };

/** The rep's words, with the quote marked where it is in the turn. */
function heard(turn: string, quote: string, startMs: number): HeardWords {
  const start = turn.indexOf(quote);
  if (start < 0) throw new Error(`"${quote}" isn't in "${turn}"`);
  return {
    turn,
    span: [start, start + quote.length],
    audioMs: [startMs, startMs + 2_400],
  };
}

function session(n: number, startedAt: string) {
  return { sessionId: id(n), startedAt, endedAt: null };
}

function commitment(
  n: number,
  fields: Partial<LedgerCommitment> & Pick<LedgerCommitment, "text" | "saidAt">,
): LedgerCommitment {
  return {
    id: id(9000 + n),
    proposalId: id(3000 + n),
    counterpart: null,
    dueDate: null,
    owner: "rep",
    ownerSource: "said",
    status: "open",
    backed: true,
    statusChangedAt: null,
    account: null,
    heard: null,
    session: session(n, fields.saidAt),
    ...fields,
  };
}

export const OVERDUE = commitment(4, {
  text: "Send Bryan Reilly the order form for signature",
  counterpart: "Bryan Reilly",
  dueDate: "2026-12-04",
  account: SUMMIT,
  saidAt: "2026-11-20T21:05:00.000Z",
  heard: heard(
    "I promised Bryan Reilly we'd send the order form for signature by December 4th.",
    "we'd send the order form for signature by December 4th",
    12_000,
  ),
});

export const THIS_WEEK = commitment(160, {
  text: "Send Idris Tanaka the renewal terms",
  counterpart: "Idris Tanaka",
  dueDate: "2026-12-23",
  account: KNIGHT,
  saidAt: "2026-12-16T23:50:00.000Z",
  heard: heard(
    "We owe, uh, we owe Idris Tanaka at Knight the renewal terms by Wednesday.",
    "we owe Idris Tanaka at Knight the renewal terms by Wednesday",
    41_000,
  ),
});

export const LATER = commitment(178, {
  text: "Send Eric Nilsson the renewal terms",
  counterpart: "Eric Nilsson",
  dueDate: "2027-02-01",
  account: GLOBALEX,
  saidAt: "2026-12-18T21:10:00.000Z",
  heard: heard(
    "We owe Eric Nilsson at Globalex Systems the renewal terms by February 1st.",
    "We owe Eric Nilsson at Globalex Systems the renewal terms by February 1st",
    8_000,
  ),
});

export const NO_DATE = commitment(30, {
  text: "Add driver training at no extra cost",
  counterpart: "Emeka Zielinski",
  saidAt: "2026-12-10T00:30:00.000Z",
  heard: heard(
    "I told Emeka Zielinski we'd add driver training at no extra cost.",
    "we'd add driver training at no extra cost",
    23_000,
  ),
});

export const ASSUMED = commitment(112, {
  text: "Share the support plan with Greta Costa",
  counterpart: "Greta Costa",
  ownerSource: "assumed",
  dueDate: "2026-12-21",
  account: SUMMIT,
  saidAt: "2026-11-23T16:30:00.000Z",
  heard: heard(
    "Greta Costa over at Summit, the support plan gets shared before the holidays.",
    "the support plan gets shared before the holidays",
    31_000,
  ),
});

export const THEIRS = commitment(201, {
  text: "Return the security questionnaire",
  counterpart: "Allan Foster",
  owner: "prospect",
  dueDate: "2026-12-22",
  account: ACME,
  saidAt: "2026-12-15T17:00:00.000Z",
  heard: heard(
    "Allan Foster said they'd get the security questionnaire back to us by Tuesday.",
    "they'd get the security questionnaire back to us by Tuesday",
    54_000,
  ),
});

export const THEIRS_OVERDUE = commitment(202, {
  text: "Confirm the pilot's start date",
  counterpart: "Allan Foster",
  owner: "prospect",
  dueDate: "2026-12-11",
  account: ACME,
  saidAt: "2026-12-02T17:00:00.000Z",
});

export const KEPT = commitment(105, {
  text: "Send Acme Dynamics the updated pricing",
  counterpart: "Acme Dynamics",
  dueDate: "2026-11-20",
  account: ACME,
  status: "kept",
  statusChangedAt: "2026-11-20T16:00:00.000Z",
  saidAt: "2026-11-17T21:10:00.000Z",
  backed: false,
  heard: heard(
    "I promised Acmi Dynamics the updated pricing by the end of the week.",
    "the updated pricing by the end of the week",
    5_000,
  ),
});

export const MISSED = commitment(9, {
  text: "Send Summit Ridge Medical the HIPAA addendum",
  counterpart: "Summit Ridge Medical",
  dueDate: "2026-12-04",
  account: SUMMIT,
  status: "missed",
  statusChangedAt: "2026-12-07T15:30:00.000Z",
  saidAt: "2026-12-01T21:25:00.000Z",
});

export const CANCELLED = commitment(34, {
  text: "The migration won't need any downtime.",
  account: ACME,
  status: "cancelled",
  statusChangedAt: "2026-12-12T10:00:00.000Z",
  saidAt: "2026-12-11T19:10:00.000Z",
});

export const ALL: readonly LedgerCommitment[] = [
  LATER,
  THIS_WEEK,
  THEIRS,
  NO_DATE,
  ASSUMED,
  OVERDUE,
  THEIRS_OVERDUE,
  KEPT,
  MISSED,
  CANCELLED,
];

export const RATES: KeptRates = {
  rep: { kept: 5, missed: 2, rate: 5 / 7 },
  prospect: { kept: 1, missed: 1, rate: null },
};

export const NO_RATES: KeptRates = {
  rep: { kept: 0, missed: 0, rate: null },
  prospect: { kept: 0, missed: 0, rate: null },
};

export function ledgerOf(commitments: readonly LedgerCommitment[], more: Partial<Ledger> = {}) {
  return {
    commitments,
    today: TODAY,
    timeZone: "America/New_York",
    rates: RATES,
    account: null,
    accountMissing: false,
    truncated: false,
    ...more,
  } satisfies Ledger;
}

export const ACME_LEDGER = ledgerOf(
  ALL.filter((each) => each.account?.id === ACME.id),
  { account: ACME },
);

/** The account page's section, for Acme Dynamics: its open ones, overdue first. */
export const ACME_OPEN: AccountCommitmentsView = {
  today: TODAY,
  open: [THEIRS_OVERDUE, THEIRS],
};

/** A send that answers as the route would, without a server. */
export async function sendLocally(
  commitmentId: string,
  change: CommitmentChange,
): Promise<CommitmentRouteResponse> {
  const row = ALL.find((each) => each.id === commitmentId) ?? OVERDUE;
  return {
    changed: true,
    commitment: {
      id: commitmentId,
      status: "status" in change ? change.status : row.status,
      owner: "owner" in change ? change.owner : row.owner,
      ownerSource: "owner" in change ? "set" : row.ownerSource,
      statusChangedAt: "status" in change ? "2026-12-19T15:00:00.000Z" : row.statusChangedAt,
    },
  };
}
