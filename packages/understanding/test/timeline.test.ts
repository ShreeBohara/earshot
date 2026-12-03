import { describe, expect, it } from "vitest";
import { answerTimeline, type TimelineSource, timelineAt } from "../src/timeline";

function line(id: string, day: number, text: string, accountId = "elm"): TimelineSource {
  return {
    id,
    accountId,
    sessionId: "conversation",
    utteranceId: id,
    recordedAt: `2026-08-${String(day).padStart(2, "0")}T12:00:00Z`,
    text,
  };
}
const sources = [
  line("birch", 4, "The stage is qualification."),
  line("ash", 5, "The deal moved to proposal."),
  line("fir", 6, "If the deal moved to negotiation we'd celebrate."),
  line("oak", 7, "They approved a budget of 46,000 dollars."),
  line("lime", 8, "The kickoff is scheduled for August 24, 2026."),
  line("iris", 9, "The kickoff is now August 27, 2026."),
  line("reed", 10, "The checklist is due August 12, 2026."),
  line("fern", 14, "We sent the checklist yesterday."),
  line("pine", 14, "The deal moved to negotiation.", "other"),
];
const ask = (prompt: string, asOf = "2026-08-15T00:00:00Z") =>
  answerTimeline(sources, { accountId: "elm", asOf, prompt });
describe("account timeline", () => {
  it("orders UTC instants without losing submillisecond precision and rejects invalid days", () => {
    const times = ["00.120001Z", "00.119999Z", "00.120Z", "00.12Z"];
    const rows = times.map((time, id) => ({
      ...line(String(id), 4, "a"),
      recordedAt: `2026-08-04T12:00:${time}`,
    }));
    rows.push({ ...line("bad", 4, "b"), recordedAt: "2026-02-30T00:00:00Z" });
    expect(timelineAt(rows, "elm", "2026-08-04T12:00:00.12000Z").map((x) => x.id)).toEqual([
      "1",
      "2",
      "3",
    ]);
    expect(timelineAt(rows, "elm", "invalid")).toEqual([]);
  });
  it("grounds the stage at the cutoff and ignores conditional transitions and other accounts", () => {
    expect(ask("What stage is the deal in?")).toEqual({ answer: "proposal", citations: ["ash"] });
    expect(ask("What was the stage?", "2026-08-04T12:00:00Z")).toEqual({
      answer: "qualification",
      citations: ["birch"],
    });
  });
  it("keeps approved budget evidence", () =>
    expect(ask("What budget was approved?").citations).toEqual(["oak"]));
  it("cites both dated observations for a revised kickoff", () => {
    expect(ask("How did kickoff change?")).toEqual({
      answer: "Kickoff moved from 2026-08-24 to 2026-08-27.",
      citations: ["lime", "iris"],
    });
  });
  it("compares matching commitments using each utterance's calendar", () => {
    expect(ask("Was the checklist late?")).toEqual({
      answer: "Due 2026-08-12, delivered 2026-08-13 (1 day late).",
      citations: ["reed", "fern"],
    });
    expect(ask("Was the invoice late?")).toEqual({ answer: null, citations: [] });
  });
  it("abstains on unrelated questions", () => {
    expect(ask("Who approved the budget?")).toEqual({ answer: null, citations: [] });
    expect(ask("What is their hiring plan?")).toEqual({ answer: null, citations: [] });
  });
});

describe("independent revision and intent cases", () => {
  const transcript = [
    line("maple", 1, "The kickoff is September 8, 2026."),
    line("alder", 2, "I misstated the kickoff date. The original target was September 10, 2026."),
    line("willow", 3, "Kickoff moved to September 14, 2026 because the lab might close."),
    line("larch", 4, "The deal advanced into procurement."),
    line("yew", 5, "An approved budget of £7100 covers the lease."),
    line("holly", 6, "The inventory is due August 8, 2026."),
    line("beech", 7, "We delivered the inventory August 7, 2026."),
    line("fig", 8, "The kickoff date is unknown."),
  ];
  const read = (prompt: string, day = 7) =>
    answerTimeline(transcript, { accountId: "elm", asOf: `2026-08-0${day}T18:00:00Z`, prompt });
  it("corrects a misstatement and distinguishes a subsequent reschedule", () => {
    expect(read("When is the kickoff?", 2)).toEqual({ answer: "2026-09-10", citations: ["alder"] });
    expect(read("What was the original kickoff date?")).toEqual({
      answer: "2026-09-10",
      citations: ["alder"],
    });
    expect(read("When is kickoff?")).toEqual({ answer: "2026-09-14", citations: ["willow"] });
    expect(read("When is kickoff?", 8)).toEqual({ answer: null, citations: [] });
  });
  it("grounds explicit stage transitions and currency", () => {
    expect(read("Which stage is the deal in?").answer).toBe("procurement");
    expect(read("What was the approved budget?").answer).toBe("7100 GBP");
  });
  it("declines unsupported attributes and yes/no questions", () => {
    expect(read("What is the kickoff venue?").answer).toBeNull();
    expect(read("Was the budget approved?").answer).toBeNull();
  });
  it("answers the requested relative delivery classification", () => {
    expect(
      read("Was inventory delivered before or after the deadline? Reply with one word."),
    ).toEqual({ answer: "before", citations: ["holly", "beech"] });
  });
});

it("withholds conflicting assertions in one utterance", () => {
  const source = line("osier", 13, "Kickoff is October 9, 2026. Kickoff is October 11, 2026.");
  expect(
    answerTimeline([source], {
      accountId: "elm",
      asOf: source.recordedAt,
      prompt: "When is kickoff?",
    }),
  ).toEqual({ answer: null, citations: [] });
});

it("grounds kickoff targets and stages in their own clause", () => {
  const rows = [
    line("juniper", 9, "The opportunity is in legal review and the proposal is ready."),
    line(
      "acacia",
      10,
      "We scheduled the kickoff for October 18, 2026 so the partners could attend.",
    ),
  ];
  const read = (prompt: string) =>
    answerTimeline(rows, { accountId: "elm", asOf: "2026-08-11T00:00:00Z", prompt });
  expect(read("What is our kickoff target?")).toEqual({
    answer: "2026-10-18",
    citations: ["acacia"],
  });
  expect(read("What is our current stage?")).toEqual({
    answer: "legal review",
    citations: ["juniper"],
  });
  expect(read("What is our target kickoff location?").answer).toBeNull();
});

it("matches possessive subjects without borrowing a different commitment", () => {
  const rows = [
    line("red", 1, "Juniper's compliance checklist is due August 12, 2026."),
    line("amber", 13, "We sent Juniper’s compliance checklist on August 13, 2026."),
    line("blue", 14, "We sent Juniper's compliance certificate on August 10, 2026."),
    line("green", 15, "We sent Juniper's compliance checklist on August 11, 2026.", "birch"),
  ];
  for (const prompt of [
    "Was Juniper’s compliance checklist sent before or after its deadline?",
    "Was Juniper's compliance checklist sent before or after the deadline?",
  ]) {
    expect(
      answerTimeline(rows, { accountId: "elm", asOf: "2026-08-16T00:00:00Z", prompt }),
    ).toEqual({ answer: "after", citations: ["red", "amber"] });
  }
});
it("does not treat a cancellation marker as a previous date", () => {
  const rows = [
    line("stone", 1, "The kickoff was cancelled."),
    line("moss", 2, "Kickoff is November 11, 2026."),
  ];
  expect(
    answerTimeline(rows, {
      accountId: "elm",
      asOf: rows[1]?.recordedAt ?? "",
      prompt: "What was the previous kickoff date?",
    }),
  ).toEqual({ answer: null, citations: [] });
});

it("keeps event dates separate from invitations and planning discussions", () => {
  const rows = [
    line("cress", 1, "The kickoff is February 23, 2027."),
    line("fennel", 2, "We sent the kickoff invitation on February 5, 2027."),
    line("thyme", 3, "We held a meeting about scheduling the kickoff on February 8, 2027."),
  ];
  expect(
    answerTimeline(rows, {
      accountId: "elm",
      asOf: "2026-08-04T00:00:00Z",
      prompt: "When is kickoff?",
    }),
  ).toEqual({ answer: "2027-02-23", citations: ["cress"] });
});
it("preserves confirmed history through cancellation and discards a misstated target", () => {
  const rows = [
    line("sage", 1, "Kickoff is March 8, 2027."),
    line("mint", 2, "I misstated the kickoff date. The original date was March 10, 2027."),
    line("dill", 3, "Kickoff moved to March 16, 2027."),
    line("anise", 4, "Kickoff was cancelled."),
  ];
  const read = (prompt: string, day: number) =>
    answerTimeline(rows, { accountId: "elm", asOf: `2026-08-0${day}T13:00:00Z`, prompt });
  expect(read("What was the previous kickoff target?", 2)).toEqual({ answer: null, citations: [] });
  expect(read("What was the previous kickoff target?", 3)).toEqual({
    answer: "2027-03-10",
    citations: ["mint"],
  });
  expect(read("When was the original kickoff?", 4)).toEqual({
    answer: "2027-03-10",
    citations: ["mint"],
  });
});

it("abstains for explicit other accounts and resolves nested slug names", () => {
  const rows = [
    line("silver", 1, "The stage is discovery.", "aster"),
    line("gold", 2, "The stage is negotiation.", "birch"),
    line("bronze", 3, "The stage is proposal.", "birch-canyon"),
  ];
  const read = (accountId: string, prompt: string) =>
    answerTimeline(rows, { accountId, asOf: "2026-08-05T00:00:00Z", prompt });
  expect(read("aster", "What stage is Birch in?")).toEqual({ answer: null, citations: [] });
  expect(read("birch", "What is Birch Canyon’s stage?")).toEqual({ answer: null, citations: [] });
  expect(read("birch-canyon", "What is Birch Canyon’s stage?")).toEqual({
    answer: "proposal",
    citations: ["bronze"],
  });
  expect(read("aster", "What is Aster's stage compared with Birch?")).toEqual({
    answer: null,
    citations: [],
  });
});

it("binds date-first scheduling to the kickoff itself", () => {
  const rows = [
    line("fernleaf", 1, "We are aiming for April 18, 2027 for our project kickoff."),
    line("rockrose", 2, "We reserved April 21, 2027 for the planning session for kickoff."),
    line("seafoam", 3, "April 25, 2027 was earmarked for our kickoff."),
    line("copper", 4, "We targeted April 29, 2027 for the kickoff invitation."),
  ];
  const read = (day: number) =>
    answerTimeline(rows, {
      accountId: "elm",
      asOf: `2026-08-0${day}T13:00:00Z`,
      prompt: "What is the kickoff target?",
    });
  expect(read(2)).toEqual({ answer: "2027-04-18", citations: ["fernleaf"] });
  expect(read(4)).toEqual({ answer: "2027-04-25", citations: ["seafoam"] });
});

it("accepts confirmation naming a date as the kickoff", () => {
  const source = line(
    "cypress",
    6,
    "The customer confirmed May 17, 2027 as its pilot kickoff date.",
  );
  expect(
    answerTimeline([source], {
      accountId: "elm",
      asOf: source.recordedAt,
      prompt: "When is kickoff?",
    }),
  ).toEqual({ answer: "2027-05-17", citations: ["cypress"] });
});

it("does not confuse the date of an announcement with its subject's scheduled date", () => {
  const rows = [
    line("rust", 1, "The kickoff will be on December 17, 2027."),
    line("slate", 2, "The kickoff was officially announced on December 2, 2027."),
    line("teal", 3, "The kickoff date was published on December 4, 2027."),
    line("plum", 4, "The kickoff was rescheduled for December 20, 2027."),
  ];
  const read = (day: number) =>
    answerTimeline(rows, {
      accountId: "elm",
      asOf: `2026-08-0${day}T13:00:00Z`,
      prompt: "When is kickoff?",
    });
  expect(read(3)).toEqual({ answer: "2027-12-17", citations: ["rust"] });
  expect(read(4)).toEqual({ answer: "2027-12-20", citations: ["plum"] });
});

it.each(["before", "after"])(
  "treats %s a date as a bound and clears a superseded exact date",
  (bound) => {
    const scheduled = line("umber", 1, "The kickoff starts on May 1, 2027.");
    const bounded = line("sienna", 2, `The kickoff starts ${bound} May 8, 2027.`);
    const read = (rows: TimelineSource[]) =>
      answerTimeline(rows, {
        accountId: "elm",
        asOf: bounded.recordedAt,
        prompt: "When is kickoff?",
      });
    expect(read([scheduled])).toEqual({ answer: "2027-05-01", citations: ["umber"] });
    expect(read([bounded])).toEqual({ answer: null, citations: [] });
    expect(read([scheduled, bounded])).toEqual({ answer: null, citations: [] });
  },
);

describe("scoped fields and commitments", () => {
  const ask = (rows: TimelineSource[], prompt: string, day = 9) =>
    answerTimeline(rows, { accountId: "elm", asOf: `2026-08-0${day}T18:00:00Z`, prompt });
  it("keeps approved spending for separate purposes distinct", () => {
    const rows = [
      line("a1", 1, "The approved training budget is £3500."),
      line("b2", 2, "The travel budget was approved at £1700."),
    ];
    expect(ask(rows, "What was the approved training budget?")).toEqual({
      answer: "3500 GBP",
      citations: ["a1"],
    });
    expect(ask(rows, "What is the budget for travel?")).toEqual({
      answer: "1700 GBP",
      citations: ["b2"],
    });
    expect(ask(rows, "What is the approved budget?")).toEqual({ answer: null, citations: [] });
  });
  it("keeps distinct kickoff targets and subjects of corrections", () => {
    const rows = [
      line("x1", 1, "The project kickoff is October 8, 2027."),
      line("y2", 2, "The pilot kickoff is October 14, 2027."),
      line(
        "z3",
        3,
        "I misstated the pilot kickoff date. The original target was October 17, 2027.",
      ),
    ];
    expect(ask(rows, "When is the project kickoff?")).toEqual({
      answer: "2027-10-08",
      citations: ["x1"],
    });
    expect(ask(rows, "When is the pilot kickoff?")).toEqual({
      answer: "2027-10-17",
      citations: ["z3"],
    });
    expect(ask(rows, "When is the kickoff?")).toEqual({ answer: null, citations: [] });
  });
  it.each(["before", "after", "by", "no later than"])(
    "does not treat delivery %s a day as an exact date",
    (bound) => {
      const rows = [
        line("p1", 1, "The manifest is due by November 17, 2027."),
        line("p2", 2, `We delivered the manifest ${bound} November 18, 2027.`),
      ];
      expect(ask(rows, "Was the manifest late?")).toEqual({ answer: null, citations: [] });
      expect(ask(rows, "When was the manifest delivered?")).toEqual({
        answer: null,
        citations: [],
      });
    },
  );
  it("cancels only the named deadline and allows a later replacement", () => {
    const rows = [
      line("r1", 1, "The diagram is due December 1, 2027."),
      line("r2", 2, "The worksheet is due December 4, 2027."),
      line("r3", 3, "The diagram deadline was cancelled."),
      line("r4", 4, "We sent the diagram December 2, 2027."),
      line("r5", 5, "The diagram deadline is December 7, 2027."),
    ];
    expect(ask(rows, "Was the diagram late?", 4)).toEqual({ answer: null, citations: [] });
    expect(ask(rows, "When was the worksheet due?", 4)).toEqual({
      answer: "2027-12-04",
      citations: ["r2"],
    });
    expect(ask(rows, "When was the diagram due?")).toEqual({
      answer: "2027-12-07",
      citations: ["r5"],
    });
  });
});

it("resolves a spending purpose named later in the question", () => {
  const rows = [
    line("dune", 1, "The approved pilot budget is 4800 euros."),
    line("shore", 2, "The travel budget was approved at 900 euros."),
  ];
  const query = {
    accountId: "elm",
    asOf: "2026-08-05T00:00:00Z",
    prompt: "What budget was approved for the pilot?",
  };
  expect(answerTimeline(rows, query)).toEqual({ answer: "4800 EUR", citations: ["dune"] });
});
it("carries an unnamed correction forward and ignores an account possessive in a history question", () => {
  const rows = [
    line("sea", 1, "The pilot kickoff is September 2, 2027."),
    line(
      "hill",
      2,
      "I misstated the wrong kickoff date. The original target was September 5, 2027.",
    ),
    line("sky", 3, "The kickoff moved to September 9, 2027."),
  ];
  const answer = (prompt: string) =>
    answerTimeline(rows, { accountId: "elm", asOf: "2026-08-05T00:00:00Z", prompt });
  expect(answer("When was Elm’s original kickoff?")).toEqual({
    answer: "2027-09-05",
    citations: ["hill"],
  });
  expect(answer("What is Elm's kickoff date?")).toEqual({
    answer: "2027-09-09",
    citations: ["sky"],
  });
  const bare = [line("bay", 1, "Kickoff is September 20, 2027.")];
  const read = (prompt: string) =>
    answerTimeline(bare, { accountId: "elm", asOf: "2026-08-05T00:00:00Z", prompt });
  expect(read("When is the pilot kickoff?")).toEqual({ answer: null, citations: [] });
  expect(read("When is kickoff?")).toEqual({ answer: "2027-09-20", citations: ["bay"] });
});
it("requires evidence for an explicit spending purpose even with only one recorded budget", () => {
  const rows = [line("coast", 1, "The approved pilot budget is 930 euros.")];
  const read = (prompt: string) =>
    answerTimeline(rows, { accountId: "elm", asOf: "2026-08-05T00:00:00Z", prompt });
  expect(read("What budget was approved for the travel program?")).toEqual({
    answer: null,
    citations: [],
  });
  expect(read("What budget was approved for Elm?")).toEqual({
    answer: "930 EUR",
    citations: ["coast"],
  });
});

describe("direct assertions about approvals and delivery", () => {
  const query = (rows: TimelineSource[], prompt: string) =>
    answerTimeline(rows, { accountId: "elm", asOf: "2026-08-15T00:00:00Z", prompt });
  const q = "Who approved the training budget?";
  const none = { answer: null, citations: [] };
  it("quotes the actor bound to a budget in either voice", () => {
    const active = line("a", 4, "Nina Shaw approved the training budget of 710 dollars.");
    const passive = line("p", 5, "The training budget was approved by the regional director.");
    for (const actor of ["No One", "Only Nina", "No manager"]) {
      expect(query([line("n", 4, `${actor} approved the training budget.`)], q)).toEqual(none);
    }
    expect(
      query([active, line("n", 6, "Nina Shaw did not approve the training budget.")], q),
    ).toEqual(none);
    for (const [positive, negative] of [
      ["a", "z"],
      ["z", "a"],
    ]) {
      const rows = [
        line(
          positive ?? "",
          5,
          "The regional director approved the training budget of 710 dollars.",
        ),
        line(negative ?? "", 5, "Regional Director did not approve the training budget."),
      ];
      expect(query(rows, q)).toEqual(none);
      expect(query(rows, "What was the training budget?")).toEqual(none);
    }
    const budgetQuery = "What was the training budget?";
    for (const denial of [
      "Mark did not approve the training budget.",
      "The training budget was not approved by Mark.",
      "Nina Shaw did not approve the training budget of 900 dollars.",
    ]) {
      const rows = [active, line("n", 6, denial)];
      expect(query(rows, q)).toEqual({ answer: "Nina Shaw", citations: ["a"] });
      expect(query(rows, budgetQuery)).toEqual({ answer: "710 USD", citations: ["a"] });
    }
    for (const denial of [
      "Nina Shaw did not approve the training budget.",
      "Nobody approved the training budget.",
      "No one approved the training budget.",
      "The training budget was revoked.",
      "The training budget was not approved.",
    ]) {
      const rows = [active, line("n", 6, denial)];
      expect(query(rows, q), denial).toEqual(none);
      expect(query(rows, budgetQuery)).toEqual(none);
    }
    expect(query([active], q)).toEqual({ answer: "Nina Shaw", citations: ["a"] });
    expect(query([active, passive], q)).toEqual({
      answer: "the regional director",
      citations: ["p"],
    });
    expect(query([active], "Who approved the training budget of 710 dollars?")).toEqual({
      answer: "Nina Shaw",
      citations: ["a"],
    });
    expect(query([active], "Who approved the training budget of 900 dollars?")).toEqual(none);
    expect(query([active], "Who approved the travel budget?")).toEqual(none);
    expect(query([active, line("c", 7, "The training budget was revoked.")], q)).toEqual(none);
    expect(
      query([active, line("b", 4, "Mark approved the training budget of 710 dollars.")], q),
    ).toEqual(none);
    for (const text of [
      "They approved the training budget.",
      "If Nina approved the training budget, we can start.",
      "Nina approved the trip and discussed the training budget.",
    ])
      expect(query([line("x", 4, text)], q)).toEqual(none);
  });
  it.each([
    "was sent",
    "went out",
    "was delivered",
    "was shipped",
    "was submitted",
    "was fulfilled",
    "was completed",
    "was received",
  ])("requires a delivery reported as '%s' to have happened by its recording date", (verb) => {
    const rows = [
      line("promise", 4, "The memo is due August 12, 2026."),
      line("observation", 7, `The memo ${verb} on August 10, 2026.`),
    ];
    expect(query(rows, "When was the memo sent?")).toEqual(none);
    expect(query(rows, "Was the memo late?")).toEqual(none);
    expect(query(rows, "When was the memo due?")).toEqual({
      answer: "2026-08-12",
      citations: ["promise"],
    });
    rows.push(line("confirmation", 11, `The memo ${verb} on August 10, 2026.`));
    expect(query(rows, "When was the memo sent?")).toEqual({
      answer: "2026-08-10",
      citations: ["confirmation"],
    });
    expect(query(rows, "Was the memo late?")).toEqual({
      answer: "Due 2026-08-12, delivered 2026-08-10 (2 days early).",
      citations: ["promise", "confirmation"],
    });
  });
  it("grounds went out in the dated deliverable", () => {
    const prompt = "When was the security memo sent?";
    const sent = line("memo", 9, "The security memo went out yesterday.");
    for (const text of [
      "The security memo went out for review at the meeting scheduled for August 14.",
      "The security memo went out of scope yesterday.",
      "I doubt the security memo went out yesterday.",
      "Nobody confirmed the security memo went out yesterday.",
      "The cover for the security memo went out yesterday.",
      "The security memo cover went out yesterday.",
      "The security memo went out tomorrow.",
      "The security memo went out on August 18, 2026.",
    ])
      expect(query([line("x", 9, text)], prompt)).toEqual(none);
    expect(
      query([sent, line("n", 10, "The security memo did not go out on August 8, 2026.")], prompt),
    ).toEqual(none);
    for (const denial of [
      "The security memo never went out yesterday.",
      "The security memo didn't go out yesterday.",
    ])
      expect(
        query([sent, { ...line("n", 9, denial), recordedAt: "2026-08-09T18:00:00Z" }], prompt),
      ).toEqual(none);
    for (const denial of [
      "The cover for the security memo did not go out yesterday.",
      "The security memo cover never went out yesterday.",
      "The training memo never went out yesterday.",
    ])
      expect(
        query([sent, { ...line("n", 9, denial), recordedAt: "2026-08-09T18:00:00Z" }], prompt),
      ).toEqual({
        answer: "2026-08-08",
        citations: ["memo"],
      });
    expect(
      query([sent, line("n", 10, "The security memo never went out yesterday.")], prompt),
    ).toEqual({ answer: "2026-08-08", citations: ["memo"] });
    expect(query([sent, line("n", 10, "The security memo never went out.")], prompt)).toEqual(none);
    expect(query([sent], prompt)).toEqual({ answer: "2026-08-08", citations: ["memo"] });
    for (const text of [
      "If the security memo went out yesterday, check the logs.",
      "The security memo never went out yesterday.",
      "The invoice went out yesterday with the security memo.",
      "The security memo went out before August 8.",
    ])
      expect(query([line("x", 9, text)], prompt)).toEqual(none);
  });
});

describe("cross-turn answers through the public timeline", () => {
  const rows = [
    line("d", 2, "Nico agreed to send the wiring plan by August 8."),
    line("r", 4, "Nico got a revised date: the wiring plan can wait until August 12."),
    line("s", 10, "Nico emailed the wiring plan on August 9."),
    line("foreign", 10, "Nico emailed the wiring plan on August 7.", "birch"),
  ];
  function query(prompt: string, day: number) {
    return answerTimeline([...rows].reverse(), {
      accountId: "elm",
      asOf: line("", day, "").recordedAt,
      prompt,
    });
  }
  it("cites each required event in order regardless of import order", () => {
    const prompt = "Did Nico send the wiring plan before, on, or after the revised date?";
    expect(query(prompt, 10)).toEqual({ answer: "before", citations: ["r", "s"] });
    expect(query(prompt, 9)).toEqual({ answer: null, citations: [] });
    expect(query(`For Birch, ${prompt}`, 10)).toEqual({ answer: null, citations: [] });
  });
  it("does not join a promise for one item to delivery of a different one", () => {
    const answer = answerTimeline(
      [
        line("promise", 2, "Nico agreed to send the wiring plan by August 8."),
        line("dispatch", 10, "Nico emailed the staffing plan on August 9."),
      ],
      {
        accountId: "elm",
        asOf: line("", 10, "").recordedAt,
        prompt: "Did Nico send the wiring plan before, on, or after the original due date?",
      },
    );
    expect(answer).toEqual({ answer: null, citations: [] });
  });
});
