// Fixtures for the account pages' stories (Phase 7 WP3): the demo CRM's Acme Dynamics, as the
// sample account histories (accounts.v1) leave it after one approved deal update and one change
// made in the CRM. Stories only: nothing in the app imports this.
import type {
  AccountHeader,
  AccountList,
  AccountPerson,
  AccountSearch,
  TimelineItem,
} from "@/lib/accounts/types";
import type { ModelAnswerView } from "@/lib/timeline/model-reader";

const id = (n: number) => `01a1c6e2-0000-7000-8000-${String(n).padStart(12, "0")}`;

export const ACME_ID = id(11);
const SESSION_D034 = id(34);
const SESSION_D171 = id(171);
const SESSION_D198 = id(198);
const PROPOSAL_D034 = id(3401);

export const ACCOUNT_LIST: AccountList = {
  total: 5,
  truncated: false,
  accounts: [
    {
      id: id(5),
      name: "Atlas Freight",
      domain: "atlas-freight.example",
      deal: { stage: "presentationscheduled", amount: 42_000, currency: "USD" },
      lastDebriefAt: "2027-02-24T13:00:00.000Z",
      debriefs: 5,
      lastActivityAt: "2027-02-24T13:00:00.000Z",
    },
    {
      id: ACME_ID,
      name: "Acme Dynamics",
      domain: "acme-dynamics.example",
      deal: { stage: "contractsent", amount: 9_500, currency: "USD" },
      lastDebriefAt: "2027-02-23T19:10:00.000Z",
      debriefs: 6,
      lastActivityAt: "2027-02-23T19:10:00.000Z",
    },
    {
      id: id(45),
      name: "Summit Ridge Medical",
      domain: "summit-ridge-medical.example",
      deal: { stage: "qualifiedtobuy", amount: 18_250, currency: "USD" },
      lastDebriefAt: "2027-02-18T20:00:00.000Z",
      debriefs: 5,
      lastActivityAt: "2027-02-18T20:00:00.000Z",
    },
    {
      id: id(46),
      name: "Harborview Marine",
      domain: "harborview-marine.example",
      deal: null,
      lastDebriefAt: "2026-11-11T21:00:00.000Z",
      debriefs: 1,
      lastActivityAt: "2026-11-11T21:00:00.000Z",
    },
    {
      id: id(2),
      name: "Birchwood Analytics",
      domain: "birchwood-analytics.example",
      deal: { stage: "appointmentscheduled", amount: 7_200, currency: "USD" },
      lastDebriefAt: null,
      debriefs: 0,
      lastActivityAt: null,
    },
  ],
};

/** The same companies before any debrief: the list's call to load the samples. */
export const LIST_WITHOUT_DEBRIEFS: AccountList = {
  total: 5,
  truncated: false,
  accounts: ACCOUNT_LIST.accounts.map((row) => ({
    ...row,
    lastDebriefAt: null,
    debriefs: 0,
    lastActivityAt: null,
  })),
};

export const EMPTY_LIST: AccountList = { total: 0, truncated: false, accounts: [] };

/** The same rows in a workspace of 1,240 companies: the list holds some, the search the rest. */
export const TRUNCATED_LIST: AccountList = { ...ACCOUNT_LIST, total: 1_240, truncated: true };

/**
 * What the search past the list answers for "harbor": Harborview Marine, which the list holds,
 * and two companies it doesn't.
 */
export const HARBOR_MATCHES: AccountSearch = {
  accounts: [
    { id: id(601), name: "Harbor Lights Logistics", domain: "harbor-lights.example" },
    { id: id(46), name: "Harborview Marine", domain: "harborview-marine.example" },
    { id: id(602), name: "Harborside Dental", domain: null },
  ],
  more: false,
};

export const ACME: AccountHeader = {
  id: ACME_ID,
  name: "Acme Dynamics",
  domain: "acme-dynamics.example",
  industry: "Manufacturing",
  city: "Columbus",
  deals: [
    {
      id: id(28),
      name: "Acme Dynamics - Expansion",
      open: true,
      currency: "USD",
      fields: [
        {
          field: "stage",
          value: "contractsent",
          provenance: {
            kind: "debrief",
            sessionId: SESSION_D034,
            debriefAt: "2027-02-23T19:10:00.000Z",
            proposalId: PROPOSAL_D034,
          },
          history: [
            {
              id: id(9001),
              old: "appointmentscheduled",
              new: "contractsent",
              changedAt: "2026-12-19T10:01:00.000Z",
              provenance: {
                kind: "debrief",
                sessionId: SESSION_D034,
                debriefAt: "2027-02-23T19:10:00.000Z",
                proposalId: PROPOSAL_D034,
              },
            },
          ],
        },
        {
          field: "amount",
          value: 10_450,
          provenance: { kind: "crm", changedAt: "2026-12-19T10:05:00.000Z" },
          history: [
            {
              id: id(9003),
              old: 9_500,
              new: 10_450,
              changedAt: "2026-12-19T10:05:00.000Z",
              provenance: { kind: "crm", changedAt: "2026-12-19T10:05:00.000Z" },
            },
            {
              id: id(9002),
              old: 6_000,
              new: 9_500,
              changedAt: "2026-12-19T10:01:00.000Z",
              provenance: {
                kind: "debrief",
                sessionId: SESSION_D034,
                debriefAt: "2027-02-23T19:10:00.000Z",
                proposalId: PROPOSAL_D034,
              },
            },
          ],
        },
        { field: "closeDate", value: "2027-01-04", provenance: { kind: "mirror" }, history: [] },
      ],
    },
    {
      id: id(29),
      name: "Acme Dynamics - Pilot",
      open: false,
      currency: "USD",
      fields: [
        { field: "stage", value: "closedwon", provenance: { kind: "mirror" }, history: [] },
        { field: "amount", value: 3_000, provenance: { kind: "mirror" }, history: [] },
        { field: "closeDate", value: "2026-09-30", provenance: { kind: "mirror" }, history: [] },
      ],
    },
  ],
};

/** An account with nothing but its name. */
export const BARE: AccountHeader = {
  id: id(2),
  name: "Birchwood Analytics",
  domain: null,
  industry: null,
  city: null,
  deals: [],
};

export const PEOPLE: readonly AccountPerson[] = [
  {
    id: id(101),
    name: "Allan Foster",
    title: "Sales Operations Lead",
    emailDomain: "acme-dynamics.example",
  },
  { id: id(102), name: "Dana Lee", title: "General Manager", emailDomain: "acme-dynamics.example" },
  {
    id: id(103),
    name: "Imani Garza",
    title: "Account Executive",
    emailDomain: "acme-dynamics.example",
  },
  { id: id(104), name: "Preeya Nair", title: null, emailDomain: null },
];

export const TURN_CHECKINS = id(5001);

export const TIMELINE: readonly TimelineItem[] = [
  {
    kind: "debrief",
    debrief: {
      sessionId: SESSION_D034,
      startedAt: "2027-02-23T19:10:00.000Z",
      focused: true,
      focus: "Acme Dynamics",
      headline: "They want weekly check-ins during onboarding.",
      turns: [
        {
          id: TURN_CHECKINS,
          text: "Some news on the Acme Dynamics expansion deal: they want weekly check-ins during onboarding.",
          recordedAt: "2027-02-23T19:10:12.000Z",
          proposals: [
            {
              proposalId: PROPOSAL_D034,
              type: "deal_update",
              status: "synced",
              record: "Acme Dynamics - Expansion",
              fields: [
                { name: "stage", value: "contract sent" },
                { name: "amount", value: 9_500 },
              ],
            },
            {
              proposalId: id(3402),
              type: "task",
              status: "proposed",
              record: null,
              fields: [
                { name: "title", value: "Set up weekly onboarding check-ins" },
                { name: "dueDate", value: "2027-03-02" },
              ],
            },
          ],
        },
        {
          id: id(5002),
          text: "Dana asked whether we can move the kickoff a week earlier.",
          recordedAt: "2027-02-23T19:11:40.000Z",
          proposals: [
            {
              proposalId: id(3403),
              type: "note",
              status: "rejected",
              record: "Acme Dynamics",
              fields: [{ name: "body", value: "Kickoff may move a week earlier." }],
            },
          ],
        },
      ],
    },
  },
  {
    kind: "change",
    change: {
      id: id(9003),
      entityId: id(28),
      entityName: "Acme Dynamics - Expansion",
      entityKind: "deal",
      field: "amount",
      old: 9_500,
      new: 10_450,
      changedAt: "2026-12-19T10:05:00.000Z",
      currency: "USD",
      provenance: { kind: "crm", changedAt: "2026-12-19T10:05:00.000Z" },
    },
  },
  {
    kind: "change",
    change: {
      id: id(9001),
      entityId: id(28),
      entityName: "Acme Dynamics - Expansion",
      entityKind: "deal",
      field: "stage",
      old: "appointmentscheduled",
      new: "contractsent",
      changedAt: "2026-12-19T10:01:00.000Z",
      currency: "USD",
      provenance: {
        kind: "debrief",
        sessionId: SESSION_D034,
        debriefAt: "2027-02-23T19:10:00.000Z",
        proposalId: PROPOSAL_D034,
      },
    },
  },
  {
    kind: "debrief",
    debrief: {
      sessionId: SESSION_D171,
      startedAt: "2027-01-25T17:00:00.000Z",
      focused: true,
      focus: "Acme Dynamics",
      headline: null,
      turns: [
        {
          id: id(5003),
          text: "They bumped the expansion to ten and a half thousand and want it signed by February 21.",
          recordedAt: "2027-01-25T17:00:30.000Z",
          proposals: [
            {
              proposalId: id(3404),
              type: "deal_update",
              status: "superseded",
              record: "Acme Dynamics - Expansion",
              fields: [
                { name: "amount", value: 10_500 },
                { name: "closeDate", value: "2027-02-21" },
              ],
            },
          ],
        },
      ],
    },
  },
  {
    kind: "debrief",
    debrief: {
      sessionId: SESSION_D198,
      startedAt: "2026-11-11T21:00:00.000Z",
      focused: false,
      focus: "Harborview Marine",
      headline: null,
      turns: [
        {
          id: id(5004),
          text: "Ping Preeya Nair at Acme about the pilot results, she asked twice.",
          recordedAt: "2026-11-11T21:02:00.000Z",
          proposals: [
            {
              proposalId: id(3405),
              type: "task",
              status: "failed",
              record: "Preeya Nair",
              fields: [{ name: "title", value: "Send Preeya the pilot results" }],
            },
          ],
        },
      ],
    },
  },
];

export const ANSWERED: ModelAnswerView = {
  kind: "answered",
  text: "They want weekly check-ins during onboarding.",
  derived: false,
  citations: [
    {
      sourceId: TURN_CHECKINS,
      number: 1,
      quote: "they want weekly check-ins during onboarding",
      recordedAt: "2027-02-23T19:10:12.000Z",
      when: "2027-02-23 19:10:12 UTC",
    },
  ],
  meta: "Groq · openai/gpt-oss-120b · 1,204 tokens in, 96 out · $0.0005",
};

export const DERIVED: ModelAnswerView = {
  kind: "answered",
  text: "The expansion grew by $4,500, from $6,000 to $10,500.",
  derived: true,
  citations: [
    {
      sourceId: id(5003),
      number: 2,
      quote: "They bumped the expansion to ten and a half thousand",
      recordedAt: "2027-01-25T17:00:30.000Z",
      when: "2027-01-25 17:00:30 UTC",
    },
    {
      sourceId: TURN_CHECKINS,
      number: 1,
      quote: "Some news on the Acme Dynamics expansion deal",
      recordedAt: "2027-02-23T19:10:12.000Z",
      when: "2027-02-23 19:10:12 UTC",
    },
  ],
  meta: "Anthropic · claude-haiku · 2 calls · 2,310 tokens in, 180 out · $0.0031",
};

export const ABSTAINED: ModelAnswerView = {
  kind: "abstained",
  text: "Earshot can’t find this in your debriefs.",
  meta: "Groq · openai/gpt-oss-120b · 1,180 tokens in, 40 out · $0.0004",
};

export const FAILED: ModelAnswerView = {
  kind: "failed",
  text: "The provider is rate limiting this key. Try again in 60 s.",
  meta: "Groq · openai/gpt-oss-120b · 0 tokens in, 0 out · $0.0000",
};
