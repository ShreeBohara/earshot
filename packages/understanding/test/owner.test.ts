// Who made a promise (Phase 7 WP4; docs/adr/0059), as tables: the rep's words around each quote,
// with the owner and how it was read. The first rows are every commitment in the sample account
// histories (accounts.v1) and the review pilot (pilot.v1), turn and quote as the logs hold them.
import { describe, expect, it } from "vitest";
import { inferOwner, type OwnerReading } from "../src/commitments";

const REP_SAID: OwnerReading = { owner: "rep", source: "said" };
const PROSPECT_SAID: OwnerReading = { owner: "prospect", source: "said" };
const ASSUMED: OwnerReading = { owner: "rep", source: "assumed" };

/** A turn with its quote in brackets: "I'll [send the deck]". */
function read(marked: string, text = "", counterpart: string | null = null): OwnerReading {
  const start = marked.indexOf("[");
  const end = marked.indexOf("]");
  if (start < 0 || end < start) throw new Error(`no [quote] in "${marked}"`);
  const turn = marked.slice(0, start) + marked.slice(start + 1, end) + marked.slice(end + 1);
  return inferOwner({ text, counterpart, turn: { text: turn, span: [start, end - 1] } });
}

describe("the sample debriefs' commitments", () => {
  it.each([
    "I promised Bryan Reilly we'd [send the order form for signature] by December 4th.",
    "I told Summit Ridge Medical we'd [send over the HIPAA addendum] by Friday.",
    "I told Emeka Zielinski we'd [add driver training at no extra cost].",
    "I promised, uh, Allan Foster [the migration won't need any downtime].",
    "I promised Acmi Dynamics [the updated pricing] by the end of the week.",
    "I told, uh, I told Greta Costa over, uh, at Summit we'd [share the support plan].",
    "We owe, uh, we owe Idris Tanaka at Knight [the renewal terms] by Wednesday.",
    "We owe Eric Nilsson at Globalex Systems [the renewal terms] by February 1st.",
    "I promised them [the reference architecture] by the end of next month.",
    "Promised Atmos Industrial [an answer on the renewal terms] by Wednesday.",
    "We, um, we we owe Mohammed Hassan at Copperleaf Retail [a revised quote] a week from today.",
    "I gave Yara Yilmaz my word we'd [have the ROI model ready].",
    "I said we'd [send over the migration plan] by Monday.",
    "I said we'd, um, I said we'd [get back to Bay Harbor Associates on the support contract] Friday.",
  ])("reads the rep in %j", (turn) => {
    expect(read(turn)).toEqual(REP_SAID);
  });
});

describe("first person is the rep", () => {
  it.each([
    "I'll [send the deck] tomorrow.",
    "We owe them [the security questionnaire].",
    "I promised [a revised quote].",
    "So, yeah, we're [sending the contract] Monday.",
    "Our legal team will [send the redlines] by Friday.",
    "We have to [get them the pricing] this week.",
    "We've got to [loop in their IT team].",
    "We're going to [set up the sandbox] for them.",
    "Dana and I will [walk them through the rollout].",
    "I'm on it: [the onboarding plan] goes out Friday.",
    "We committed to [a two-week pilot].",
    "We need to [send them the SOC 2 report].",
    "I won't [miss the Friday deadline] again.",
  ])("%j", (turn) => {
    expect(read(turn)).toEqual(REP_SAID);
  });
});

describe("a third party is the prospect", () => {
  it.each([
    "They'll [send the security questionnaire] by Friday.",
    "Dana will [get us the signed order form].",
    "Their legal team owes us [the redlines].",
    "Sean Murphy is [sending the purchase order] next week.",
    "Acme's procurement team promised [a PO number] by Monday.",
    "The customer is [booking the kickoff].",
    "She's going to [loop in their CFO].",
    "He'd [confirm the headcount] by Tuesday.",
    "Dana's [sending the usage numbers].",
    "Summit Ridge Medical will [sign by the end of the month].",
  ])("%j", (turn) => {
    expect(read(turn)).toEqual(PROSPECT_SAID);
  });
});

describe("reported speech", () => {
  it.each([
    ["Dana said they'd [send the redlines] Friday.", PROSPECT_SAID],
    ["Dana said we'd [send the deck] by Friday.", REP_SAID],
    ["I told Dana we'd [send the deck] by Friday.", REP_SAID],
    ["Dana told me [the redlines are coming] Friday.", PROSPECT_SAID],
    ["I told them [the migration won't need any downtime].", REP_SAID],
    ["They said we'd [get the signed form] by Monday.", PROSPECT_SAID],
    ["I told Dana she'd [get the pricing] by Friday.", REP_SAID],
    ["I think they'll [send the security questionnaire] this week.", PROSPECT_SAID],
    ["I heard their CFO will [sign off] next week.", PROSPECT_SAID],
    ["Dana mentioned we'd [cover the training costs].", REP_SAID],
    ["[The migration won't need any downtime], I promised them.", REP_SAID],
    ["[The redlines come back Friday], Dana said.", PROSPECT_SAID],
  ] as const)("%j", (turn, reading) => {
    expect(read(turn)).toEqual(reading);
  });
});

describe("requests belong to whoever is asked", () => {
  it.each([
    ["Dana asked us to [send the security questionnaire].", REP_SAID],
    ["We asked them to [sign by Friday].", PROSPECT_SAID],
    ["They want us to [send a revised quote].", REP_SAID],
    ["We're waiting on Dana for [the signed order form].", PROSPECT_SAID],
    ["They're waiting on us for [the pricing].", REP_SAID],
    ["Their CFO wants to see [the ROI model].", REP_SAID],
    ["They need [the pricing] by Friday.", REP_SAID],
    ["We need [their headcount] by Monday.", PROSPECT_SAID],
  ] as const)("%j", (turn, reading) => {
    expect(read(turn)).toEqual(reading);
  });
});

describe("receiving flips it", () => {
  it.each([
    ["They'll get [the pricing] by Friday.", REP_SAID],
    ["We'll get [the signed order form] by Monday.", PROSPECT_SAID],
    ["We should hear back from them about [the pilot] next week.", PROSPECT_SAID],
    ["We'll get back to them on [the support contract] Friday.", REP_SAID],
    ["We'll get them [the deck] tomorrow.", REP_SAID],
  ] as const)("%j", (turn, reading) => {
    expect(read(turn)).toEqual(reading);
  });
});

describe("negations", () => {
  it.each([
    // A promise denied isn't one: nothing else says, so the rep is assumed.
    ["We never promised [a discount].", ASSUMED],
    ["I didn't tell them [the migration would be free].", ASSUMED],
    ["We don't owe them [a second pilot].", ASSUMED],
    // A denied promise passes to the frame before it.
    ["I don't owe them anything, they owe us [the signed form].", PROSPECT_SAID],
    ["It's not on us, their legal team owes us [the redlines].", PROSPECT_SAID],
    ["Not me, Dana will [send it] over.", PROSPECT_SAID],
    // A negated modal still commits its subject.
    ["They won't [need any downtime] for the cutover.", PROSPECT_SAID],
    ["We can't [ship the integration] before March.", REP_SAID],
    ["I don't think we can [do the migration] without downtime.", REP_SAID],
  ] as const)("%j", (turn, reading) => {
    expect(read(turn)).toEqual(reading);
  });
});

describe("nothing said", () => {
  it.each([
    "[Send the deck] by Friday.",
    "[The migration] won't need any downtime.",
    "You'll get [the pricing] by Friday.",
    "It'll [be ready] Monday.",
    "On Friday, [the renewal terms].",
  ])("assumes the rep in %j", (turn) => {
    expect(read(turn)).toEqual(ASSUMED);
  });

  it("reads a lowercase transcript's names from the counterpart", () => {
    expect(read("dana lee will [send the redlines] friday.", "", "Dana Lee")).toEqual(
      PROSPECT_SAID,
    );
    expect(read("dana will [send the redlines] friday.", "", "Dana Lee")).toEqual(PROSPECT_SAID);
    expect(read("dana will [send the redlines] friday.")).toEqual(ASSUMED);
  });

  it("reads the frame from the sentence the quote is in, not the one before", () => {
    expect(read("They owe us the form. [Send the deck] Friday.")).toEqual(ASSUMED);
    expect(read("Send the deck. They'll [book the kickoff] after.")).toEqual(PROSPECT_SAID);
  });
});

describe("the commitment's own text", () => {
  it.each([
    ["Dana will send the redlines", PROSPECT_SAID],
    ["They owe us the signed order form", PROSPECT_SAID],
    ["We'll send the deck", REP_SAID],
    ["Send Bryan Reilly the order form for signature", ASSUMED],
    ["Send the deck so they can review it", ASSUMED],
    ["The migration won't need any downtime.", ASSUMED],
  ] as const)("decides %j without a turn", (text, reading) => {
    expect(inferOwner({ text })).toEqual(reading);
  });

  it("decides when the turn says nothing, and gives way when it does", () => {
    const turn = { text: "Send the deck by Friday.", span: [0, 13] as const };
    expect(inferOwner({ text: "They'll send the deck", turn })).toEqual(PROSPECT_SAID);
    const said = { text: "We'll send the deck by Friday.", span: [6, 19] as const };
    expect(inferOwner({ text: "They'll send the deck", turn: said })).toEqual(REP_SAID);
  });

  it("ignores a span outside the turn", () => {
    const turn = { text: "They'll send it.", span: [10, 40] as const };
    expect(inferOwner({ text: "Send it", turn })).toEqual(ASSUMED);
  });

  it("reads a long turn in time proportional to its length", () => {
    const turn = `${"we will, uh, ".repeat(5_000)}[send it].`;
    const started = performance.now();
    expect(read(turn)).toEqual(REP_SAID);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("long and odd turns", () => {
  it("reads a turn of capitals, or of pairs, in time proportional to its length", () => {
    for (const filler of ["Acme Dynamics Group ", "Dana and Sam and "]) {
      const turn = `${filler.repeat(5_000)}will [send it].`;
      const started = performance.now();
      read(turn);
      expect(performance.now() - started).toBeLessThan(2_000);
    }
  });
});
