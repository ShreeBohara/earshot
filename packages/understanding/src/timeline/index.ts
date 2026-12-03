import { findAmounts, findDates } from "../normalize";

export interface TimelineSource {
  id: string;
  accountId: string;
  sessionId: string;
  utteranceId: string;
  recordedAt: string;
  text: string;
}

// Keep all fractional digits. Date.parse alone silently rounds evidence to milliseconds.
function instant(value: string): string | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?Z$/.exec(value);
  if (!match) return null;
  const seconds = match[1];
  const date = new Date(`${seconds}Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== seconds) return null;
  const digits = match[2] ?? "";
  let end = digits.length;
  while (end > 0 && digits[end - 1] === "0") end--;
  return seconds + digits.slice(0, end);
}

export function isTimelineInstant(value: string): boolean {
  return instant(value) !== null;
}

function cmp(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function timelineAt(
  sources: readonly TimelineSource[],
  accountId: string,
  asOf: string,
): TimelineSource[] {
  const cutoff = instant(asOf);
  if (!accountId || !cutoff) return [];
  const eligible = sources.flatMap((source) => {
    if (
      !source ||
      source.accountId !== accountId ||
      ![source.id, source.utteranceId, source.sessionId, source.text].every(
        (v) => typeof v === "string" && v.trim(),
      )
    )
      return [];
    const time = instant(source.recordedAt);
    return time && time <= cutoff ? [{ time, source }] : [];
  });
  const ids = new Set<string>();
  for (const { source } of eligible) {
    if (ids.has(source.id)) return [];
    ids.add(source.id);
  }
  return eligible
    .sort((a, b) => cmp(a.time, b.time) || cmp(a.source.id, b.source.id))
    .map((row) => row.source);
}

type Topic = "stage" | "kickoff" | "budget" | "due" | "actual";
interface Fact {
  topic: Topic;
  value: string;
  source: TimelineSource;
  clause: string;
  subject: string;
  approver?: string | undefined;
  deniedActor?: string | undefined;
  role?: "denied-date" | "prior" | "original" | "reschedule" | undefined;
}

const kickoff = /\bkick[ -]?off\b/i;
const stage =
  /^(discovery|qualification|evaluation|proposal|negotiation|closed won|closed lost|prospecting)$/i;
const actual = /\b(sent|delivered|submitted|completed|received|shipped|fulfilled|went out)\b/i;
const due =
  /\b(due|promised|committed|deadline|agreed to|will (?:send|deliver|submit|complete|ship))\b/i;
const uncertain =
  /\b(if|unless|maybe|might|could|would|possibly|tentative(?:ly)?|pending|proposed|hoping|hoped|not|never|no longer|awaiting|either|or)\b|n['’]t\b/i;

// A custom stage needs an explicit pipeline transition. The capture stops at a
// clause boundary so the rationale cannot become part of the label.
function stageValue(clause: string): string | undefined {
  const transition =
    /\b(?:stage (?:is|was|became)|(?:deal|opportunity) (?:is|was) (?:now )?in|(?:moved|advanced) (?:the (?:deal|opportunity) )?(?:in)?to|entered)\b/i;
  const label = clause
    .split(transition)[1]
    ?.trim()
    .split(/[,;]|\b(?:and|but|because|after|today|yesterday|stage)\b/i)[0]
    ?.trim();
  if (label && stage.test(label)) return label;
  if (!/\b(deal|opportunity|pipeline|stage)\b/i.test(clause)) return;
  if (label && /^[a-z]+(?:[ -][a-z]+){0,2}$/i.test(label)) return label;
}

const correction =
  /\b(misstated|misspoke|mistaken|incorrect|correction|corrected|got .{0,24}wrong)\b/i;
const invalidated =
  /\b(cancelled|canceled|unknown|unconfirmed|undecided|rescinded|withdrawn|revoked|no longer (?:set|scheduled|approved)|(?:date|stage|budget) is (?:unclear|wrong))\b/i;

function kickoffAssertion(clause: string, recordedAt: string): boolean {
  // Bind the scheduling verb to the event itself. A kickoff invitation or a
  // meeting about a kickoff has its own date.
  if (/\b(?:discussed|mentioned|talked about|considered|debated|reviewed)\b/i.test(clause))
    return false;
  const event =
    /\b(?:for|as) (?:the |our |their |its |a )?(?:project |pilot )?kick[ -]?off(?: date)?(?:[,.!]|$)/i.exec(
      clause.trim(),
    );
  if (event) {
    const prefix = clause.trim().slice(0, event.index).trim();
    const dates = findDates(prefix, recordedAt, "UTC");
    const date = dates[0];
    if (dates.length === 1 && date) {
      const assertion = `${prefix.slice(0, date.start)}<date>${prefix.slice(date.end)}`;
      if (
        /\b(?:target(?:ed|ing)?|aim(?:ed|ing)? (?:at|for)|reserv(?:ed|ing)|earmark(?:ed|ing)|pencill?ed in|confirmed|set|agreed on|chose|picked) <date>$/i.test(
          assertion,
        ) ||
        /<date> (?:is|was|has been) (?:reserved|earmarked|pencill?ed in|targeted)$/i.test(assertion)
      )
        return true;
    }
  }
  const normalized = clause.replace(/\bis now\b/gi, "is");
  const predicate =
    /(?:\bkick[ -]?off(?: (?:date|target))?|\b(?:date|target) for (?:the )?kick[ -]?off) (?:is|was|will be|has been|remains) /i.exec(
      normalized,
    );
  if (predicate) {
    const complement = normalized.slice(predicate.index + predicate[0].length).trim();
    if (invalidated.test(complement)) return true;
    const date = findDates(complement, recordedAt, "UTC")[0];
    if (!date) return false;
    const linker = complement.slice(0, date.start).trim().toLowerCase();
    return /^(?:(?:originally |officially )?(?:scheduled|set|rescheduled|moved|shifted|confirmed|pushed|agreed) )?(?:on|for|to|from|before|after|by|no later than|no earlier than)?$/.test(
      linker,
    );
  }
  return (
    /\bkick[ -]?off(?: (?:date|target))? (?:moved|starts|shifted|rescheduled|scheduled|confirmed|set|got pushed)\b/i.test(
      clause,
    ) ||
    /\b(?:scheduled|rescheduled|set|confirmed|moved|pushed|agreed on) (?:our |the |their )?(?:pilot |project )?kick[ -]?off(?: (?:date|target))? (?:for|to|on|from|as)\b/i.test(
      clause,
    )
  );
}

const nonSubjects = new Set(
  "approved authorized confirmed scheduled rescheduled moved wrong incorrect mistaken original total latest previous new corrected actual tentative proposed current initial agreed planned final real revised right the a an its our their my your this that what when how in did is was for of to on and or before after".split(
    " ",
  ),
);
const commonSubjects = new Set(
  "pilot project training travel implementation onboarding marketing operating operations annual capital research engineering rollout procurement".split(
    " ",
  ),
);

function fieldSubject(text: string, topic: Topic, accountId: string): string {
  if (topic !== "budget" && topic !== "kickoff") return "";
  const mention = (topic === "budget" ? /\bbudget\b/i : kickoff).exec(text);
  if (!mention) return "";
  const before = text.slice(0, mention.index).trimEnd().toLowerCase();
  const preceding = before.match(/[a-z]+/g)?.at(-1) ?? "";
  const after = text.slice(mention.index + mention[0].length).toLowerCase();
  const following = /^ for (?:the |our |their )?([a-z]+)/.exec(after)?.[1];
  const accountWords = accountId.toLowerCase().split(/[^a-z]+/);
  const allowed = (word: string) =>
    !!word && !accountWords.includes(word) && !nonSubjects.has(word);
  // Recognize purpose nouns inside a noun phrase, not an arbitrary previous
  // verb, account possessive, or adjective from a correction.
  if (
    allowed(preceding) &&
    (commonSubjects.has(preceding) ||
      /\b(?:the|our|their|its|approved|a|an) [a-z]+$/.test(before)) &&
    !/['’]s$/.test(before)
  )
    return preceding;
  if (
    following &&
    allowed(following) &&
    (commonSubjects.has(following) || /^ for (?:the|our|their) /.test(after))
  )
    return following;
  return "";
}

function scopedFacts(rows: Fact[], topic: Topic, question: string, accountId: string): Fact[] {
  if (topic !== "kickoff" && topic !== "budget") return rows;
  const known = new Set(rows.map((row) => row.subject).filter(Boolean));
  const words = new Set(question.toLowerCase().match(/[a-z]+/g) ?? []);
  const matched = [...known].filter((subject) => words.has(subject));
  if (matched.length > 1 || (!matched.length && known.size > 1)) return [];
  const requested = fieldSubject(question, topic, accountId);
  if (requested && !known.has(requested)) return [];
  // "What budget was approved for the travel program?" names a purpose
  // after the predicate, even if the recorded budget is for another program.
  const purpose = /\bfor (?:the |our |their )?([a-z]+)(?: (?:program|initiative|team))?\s*$/.exec(
    question.trim(),
  )?.[1];
  const accountWords = accountId.toLowerCase().split(/[^a-z]+/);
  if (
    purpose &&
    !accountWords.includes(purpose) &&
    !nonSubjects.has(purpose) &&
    !known.has(purpose)
  )
    return [];
  const selected = matched[0] || [...known][0] || "";
  const seen = new Set<string>();
  const scoped = rows.filter((row) => {
    if (row.subject) {
      seen.add(row.subject);
      return row.subject === selected;
    }
    // Only carry an unnamed reference forward while its antecedent is unique.
    return known.size === 0 || (seen.size === 1 && seen.has(selected));
  });
  return topic === "budget" ? supportedFacts(scoped) : scoped;
}

function actorKey(actor: string): string {
  return actor.toLowerCase().replace(/^the /, "");
}

// Process retractions after affirmative claims at the same instant. Source IDs
// order citations but cannot settle conflicting statements.
function supportedFacts(rows: Fact[]): Fact[] {
  const retraction = (f: Fact) =>
    !!f.deniedActor || f.role === "denied-date" || (!f.value && !f.approver);
  const ordered = [...rows].sort(
    (a, b) =>
      cmp(instant(a.source.recordedAt) ?? "", instant(b.source.recordedAt) ?? "") ||
      Number(retraction(a)) - Number(retraction(b)),
  );
  let supported: Fact[] = [];
  for (const row of ordered) {
    if (!retraction(row)) {
      supported.push(row);
      continue;
    }
    let conflict = false;
    supported = supported.filter((prior) => {
      if (row.value && prior.value !== row.value) return true;
      if (
        row.deniedActor &&
        row.deniedActor !== "*" &&
        actorKey(prior.approver ?? "") !== row.deniedActor
      )
        return true;
      if (instant(prior.source.recordedAt) === instant(row.source.recordedAt)) conflict = true;
      return false;
    });
    if (conflict || (!row.deniedActor && row.role !== "denied-date"))
      supported.push({ ...row, value: "", approver: undefined });
  }
  return supported;
}

// A quoted actor is evidence only when the approval predicate joins it directly
// to the requested budget. Reduce one unambiguous amount to a grammar token.
function budgetPhrase(text: string): boolean {
  return /^(?:(?:the|a|an|our|their|its) )?(?:# )?(?:[a-z-]+ )?budget(?: (?:of |for )?#)?$/i.test(
    text,
  );
}

function budgetApprover(text: string): string | undefined {
  const parts = text.trim().split(/ (?:approved|authorized|signed off on) /i);
  const [left, right] = parts;
  if (parts.length !== 2 || !left || !right) return;
  const passive = / was$/i.test(left) && /^by /i.test(right);
  const budget = passive ? left.slice(0, -4) : right;
  const actor = passive ? right.slice(3) : left;
  if (
    !budgetPhrase(budget) ||
    /\b(and|or|they|we|she|he|it|someone|nobody|who|only|no|one|neither|everyone|somebody|anyone|i|you|perhaps|apparently|reportedly|yesterday|today)\b/i.test(
      actor,
    )
  )
    return;
  if (
    /^(?:(?:the|our|their) )?(?:[a-z-]+ ){0,3}(?:director|manager|lead|chief|president|officer|controller|chair|head|committee|board|cfo|ceo|vp)$/i.test(
      actor,
    ) ||
    /^[A-Z][a-zA-Z’'-]*(?: [A-Z][a-zA-Z’'-]*){0,2}$/.test(actor)
  )
    return actor;
}

function facts(source: TimelineSource): Fact[] {
  const found: Fact[] = [];
  let correctingKickoff = false;
  let correctionSubject = "";
  for (const sentence of source.text.match(/[^.!?;\n]+(?:\.\d+)*[.!?;]?/g) ?? []) {
    if (sentence.endsWith("?")) continue;
    const clause =
      sentence
        .replace(/[.!;]$/, "")
        .split(/\b(?:because|so (?:that|the|we|they|our|their))\b/i)[0] ?? "";
    const mentionedKickoff = kickoff.test(clause);
    if (mentionedKickoff && correction.test(clause)) {
      correctingKickoff = true;
      correctionSubject = fieldSubject(clause, "kickoff", source.accountId);
    }
    const original = /\boriginal(?:ly)?\b/i.test(clause);
    const continuation =
      correctingKickoff && /\b(original|target|date|actually|should have|correct)\b/i.test(clause);
    const add = (
      topic: Topic,
      value: string,
      role?: Fact["role"],
      approver?: string,
      deniedActor?: string,
    ) =>
      found.push({
        topic,
        value,
        source,
        clause,
        role,
        approver,
        deniedActor,
        subject:
          fieldSubject(clause, topic, source.accountId) ||
          (topic === "kickoff" && continuation ? correctionSubject : ""),
      });
    const field =
      mentionedKickoff || continuation
        ? "kickoff"
        : /\bbudget\b/i.test(clause)
          ? "budget"
          : /\bstage\b/i.test(clause)
            ? "stage"
            : null;
    if (/\b(if|unless|might|could|would)\b/i.test(clause)) continue;
    if (field === "kickoff" && !continuation && !kickoffAssertion(clause, source.recordedAt))
      continue;
    if (field && (invalidated.test(clause) || /\b(?:either|or)\b/i.test(clause))) {
      add(field, "");
      continue;
    }
    if (due.test(clause) && invalidated.test(clause)) {
      add("due", "");
      continue;
    }
    if (field === "budget") {
      const affirmative = clause
        .replace(/\b(?:did not|didn['’]t|never) (?:approve|authorize|sign off on)\b/i, "approved")
        .replace(/\bnever (?:approved|authorized|signed off on)\b/i, "approved")
        .replace(/\b(?:was not|wasn['’]t|was never) (?:approved|authorized)\b/i, "was approved");
      const universal = /^(?:no one|nobody) (?:approved|authorized|signed off on) /i.exec(
        clause.trim(),
      );
      if (affirmative !== clause || universal) {
        const assertion = universal ? affirmative.trim().slice(universal[0].length) : affirmative;
        const amounts = findAmounts(assertion);
        const amount = amounts[0];
        const phrase = amount
          ? `${assertion.slice(0, amount.start)}#${assertion.slice(amount.end)}`
          : assertion;
        if (
          (universal && budgetPhrase(phrase.trim())) ||
          (/ was approved$/i.test(phrase) &&
            budgetPhrase(phrase.trim().replace(/ was approved$/i, "")))
        ) {
          if (!amount) add("budget", "");
          else if (amounts.length === 1 && amount.currency && !amount.ambiguous)
            add("budget", `${amount.value} ${amount.currency}`, undefined, undefined, "*");
        } else {
          const actor = budgetApprover(phrase);
          if (actor && amounts.length <= 1 && !amount?.ambiguous)
            add(
              "budget",
              amount?.currency ? `${amount.value} ${amount.currency}` : "",
              undefined,
              undefined,
              actorKey(actor),
            );
        }
        continue;
      }
    }
    const deniedDispatch = /\b(?:(?:did not|didn['’]t) go out|never went out)\b/i.exec(clause);
    if (deniedDispatch) {
      const tail = clause.slice(deniedDispatch.index + deniedDispatch[0].length).trim();
      const dates = findDates(tail, source.recordedAt, "UTC");
      const date = dates[0];
      if (
        !tail ||
        (dates.length === 1 &&
          date &&
          /^(?:on)?$/i.test(tail.slice(0, date.start).trim()) &&
          !tail.slice(date.end).trim())
      ) {
        if (date?.certain && date.readings.length === 1 && date.readings[0])
          add("actual", date.readings[0], "denied-date");
        else add("actual", "");
      } else if (
        dates.length > 1 &&
        dates[0] &&
        dates.at(-1)?.end === tail.length &&
        /^(?:on)?$/i.test(tail.slice(0, dates[0].start).trim()) &&
        dates
          .slice(1)
          .every((part, i) =>
            /^(?:or|and)(?: on)?$/i.test(tail.slice(dates[i]?.end, part.start).trim()),
          )
      ) {
        add("actual", "");
      }
      continue;
    }
    if (uncertain.test(clause)) continue;
    const label = stageValue(clause);
    if (label) add("stage", label);
    if (field === "budget" && /\b(approved|authorized|signed off)\b/i.test(clause)) {
      const amounts = findAmounts(clause);
      const amount = amounts[0];
      const phrase = amount
        ? `${clause.slice(0, amount.start)}#${clause.slice(amount.end)}`
        : clause;
      add(
        "budget",
        amount && amounts.length === 1 && !amount.ambiguous && amount.currency
          ? `${amount.value} ${amount.currency}`
          : "",
        undefined,
        amounts.length <= 1 && !amount?.ambiguous ? budgetApprover(phrase) : undefined,
      );
    }
    const outgoing = /\bwent out\b/i.exec(clause);
    if (
      outgoing &&
      (!/^(?:(?:the|our|their|a) )?[a-z-]+(?: [a-z-]+){0,4}$/i.test(
        clause.slice(0, outgoing.index).trim(),
      ) ||
        /\b(whether|think|wonder|believe|thought|and|when|said|before|after|for|of|about|with|regarding)\b/i.test(
          clause,
        ))
    )
      continue;
    const topic =
      field === "kickoff"
        ? field
        : due.test(clause)
          ? "due"
          : actual.test(clause)
            ? "actual"
            : null;
    if (!topic || (topic === "actual" && /\b(will|should|must|to be)\b/i.test(clause))) continue;
    const datedClause = clause.replace(/\bis now\b/gi, "is");
    const dates = findDates(datedClause, source.recordedAt, "UTC");
    if (
      (topic === "kickoff" || topic === "actual") &&
      dates.some(
        (date) =>
          /\b(?:before|after|by|no later than|no earlier than)$/.test(
            datedClause.slice(0, date.start).trimEnd().toLowerCase(),
          ) || /^(?:before|after|by|no later than|no earlier than)\b/i.test(date.text),
      )
    ) {
      add(topic, "");
      continue;
    }
    const moved = topic === "kickoff" && /\bfrom\b/i.test(clause) && /\bto\b/i.test(clause);
    const date = dates.length === 1 ? dates[0] : moved && dates.length === 2 ? dates[1] : undefined;
    if (date?.certain && date.readings.length === 1 && date.readings[0]) {
      if (outgoing) {
        const prefix = datedClause.slice(outgoing.index + outgoing[0].length, date.start).trim();
        if (!/^(?:on)?$/i.test(prefix) || datedClause.slice(date.end).trim()) continue;
      }
      if (topic === "actual" && date.readings[0] > source.recordedAt.slice(0, 10)) {
        add("actual", "");
        continue;
      }
      const prior = dates[0];
      if (
        moved &&
        dates.length === 2 &&
        prior?.certain &&
        prior.readings.length === 1 &&
        prior.readings[0]
      )
        add(topic, prior.readings[0], "prior");
      add(
        topic,
        date.readings[0],
        original
          ? "original"
          : moved || /\b(rescheduled|moved|pushed|now)\b/i.test(clause)
            ? "reschedule"
            : undefined,
      );
      if (topic === "kickoff") correctingKickoff = false;
    } else if (topic === "kickoff" && dates.length > 0) add(topic, "");
  }
  return found;
}

function latest(facts: Fact[]): Fact | undefined {
  const last = facts.at(-1);
  if (!last?.value) return;
  const time = instant(last.source.recordedAt);
  return facts.some(
    (f) =>
      (f.source.id !== last.source.id || !last.role) &&
      instant(f.source.recordedAt) === time &&
      f.value.toLowerCase() !== last.value.toLowerCase(),
  )
    ? undefined
    : last;
}

const empty = () => ({ answer: null, citations: [] as string[] });
const stop = new Set(
  "a an the what when was were is are did we they it its my your his her their our on by in for to of how many days before after relative delivery promised target whether arrive arrived late early ahead behind schedule time actually actual compared with than promised committed commitment deadline due date send sent deliver delivered submit submitted complete completed ship shipped received fulfillment fulfilled went out happen happened original originally most recent current last get does this that as at and or".split(
    " ",
  ),
);

function subjectWords(text: string): string[] {
  const words =
    text
      .toLowerCase()
      .replace(/['’]s\b/g, "")
      .match(/[a-z]+/g) ?? [];
  return words.filter((word) => !stop.has(word));
}

// Compare only human-readable account identifiers. Source IDs and other
// accounts' transcript text carry no authority to answer a question.
function namesOtherAccount(
  sources: readonly TimelineSource[],
  selected: string,
  question: string,
): boolean {
  const words = question.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const ids = new Set(sources.map((source) => source?.accountId));
  ids.add(selected);
  const mentions: { id: string; start: number; end: number }[] = [];
  for (const id of ids) {
    if (typeof id !== "string") continue;
    const label = id.toLowerCase().replace(/^(?:acct|account)[-_ ]/, "");
    if (
      !/^[a-z]+(?:[-_ ][a-z]+)*$/.test(label) ||
      label.length < 3 ||
      /^[a-f]{12,}$/.test(label) ||
      /^[a-z]{25,}$/.test(label)
    )
      continue;
    const name = label.split(/[-_ ]/);
    for (let start = 0; start < words.length; start++) {
      if (name.every((word, index) => words[start + index] === word))
        mentions.push({ id, start, end: start + name.length });
    }
  }
  // "Birch" inside "Birch Canyon" is part of the longer name.
  return mentions.some(
    (mention) =>
      mention.id !== selected &&
      !mentions.some(
        (longer) =>
          longer.start <= mention.start &&
          longer.end >= mention.end &&
          longer.end - longer.start > mention.end - mention.start,
      ),
  );
}

export function answerTimeline(
  sources: readonly TimelineSource[],
  query: { accountId: string; asOf: string; prompt: string },
): { answer: string | null; citations: string[] } {
  const prompt = query.prompt.toLowerCase().trim();
  if (namesOtherAccount(sources, query.accountId, prompt)) return empty();
  const question =
    prompt.split(/[?]|\b(?:answer|respond|reply|return|format) (?:in|with|as|only)\b/)[0] ?? "";
  const actorQuestion = /^who (?:approved|authorized|signed off on) (.+)$/.exec(
    question.trim(),
  )?.[1];
  if (actorQuestion) {
    const amounts = findAmounts(actorQuestion);
    const amount = amounts[0];
    if (amounts.length > 1 || (amount && (!amount.currency || amount.ambiguous))) return empty();
    const phrase = amount
      ? `${actorQuestion.slice(0, amount.start)}#${actorQuestion.slice(amount.end)}`
      : actorQuestion;
    if (!budgetPhrase(phrase)) return empty();
    const budgets = timelineAt(sources, query.accountId, query.asOf)
      .flatMap(facts)
      .filter((fact) => fact.topic === "budget");
    const rows = scopedFacts(budgets, "budget", question, query.accountId);
    const last = rows.at(-1);
    if (!last?.approver || (amount && last.value !== `${amount.value} ${amount.currency}`))
      return empty();
    if (
      rows.some(
        (row) =>
          instant(row.source.recordedAt) === instant(last.source.recordedAt) &&
          (row.approver !== last.approver || row.value !== last.value),
      )
    )
      return empty();
    return { answer: last.approver, citations: [last.source.id] };
  }
  if (
    /\b(who|why|whose|where|predict|risk|reason|owner|how likely|confidence|probability|likelihood|recommend|currency conversion|venue|location|agenda|attendees|address|duration|spent|remaining|variance|increase|decrease|percentage)\b/.test(
      prompt,
    )
  )
    return empty();
  const all = timelineAt(sources, query.accountId, query.asOf).flatMap(facts);
  const subjects: Topic[] = [];
  if (/\bstage\b/.test(prompt)) subjects.push("stage");
  if (kickoff.test(prompt)) subjects.push("kickoff");
  if (/\bbudget\b/.test(prompt)) subjects.push("budget");
  if (subjects.length > 1) return empty();
  const topic = subjects[0];
  if (topic) {
    const relevant = scopedFacts(
      all.filter((f) => f.topic === topic),
      topic,
      question,
      query.accountId,
    );
    if (/^(?:did|does|do|was|were|is|are|has|have|will|can|could)\b/.test(question)) return empty();
    if (
      topic === "kickoff" &&
      !/\b(when|date|day|target|scheduled|rescheduled|change|history|moved)\b/.test(question)
    )
      return empty();
    if (topic === "stage" && !/\b(what|which|current|identify|name)\b/.test(question))
      return empty();
    if (topic === "budget" && !/\b(what|how much|amount|approved budget)\b/.test(question))
      return empty();
    // An amendment to the original date also fixes the current date until a
    // later reschedule has established a distinct schedule.
    const originalFacts = relevant.filter((f) => f.role === "original");
    const first = originalFacts.length ? latest(originalFacts) : relevant[0];
    // Replace the mistaken initial schedule in the history itself, so an
    // explicitly corrected value cannot reappear as a previous target.
    const rescheduled = relevant.findIndex((f) => f.role === "reschedule");
    const firstAmendment = originalFacts[0];
    const amendmentIndex = firstAmendment ? relevant.indexOf(firstAmendment) : -1;
    const historyStart = rescheduled < 0 ? amendmentIndex : Math.min(rescheduled, amendmentIndex);
    let current = relevant;
    if (topic === "kickoff" && originalFacts.length && first) {
      current = [
        first,
        ...relevant.slice(Math.max(0, historyStart)).filter((f) => f.role !== "original"),
      ];
    }
    if (
      topic === "kickoff" &&
      /\boriginal(?:ly)?\b/.test(question) &&
      !/\b(now|current|changed?|previous|before)\b/.test(question)
    ) {
      if (!first?.value) return empty();
      const originals = originalFacts.length
        ? originalFacts
        : relevant.filter(
            (f) =>
              instant(f.source.recordedAt) === instant(first.source.recordedAt) &&
              f.role !== "reschedule",
          );
      const original = latest(originals);
      return original ? { answer: original.value, citations: [original.source.id] } : empty();
    }
    const last = latest(current);
    if (!last || !first) return empty();
    if (
      /\b(history|changed?|moved|rescheduled|previous|before|original(?:ly)?)\b/.test(prompt) &&
      topic === "kickoff"
    ) {
      if (/\b(previous|before)\b/.test(prompt)) {
        const prior = [...current].reverse().find((f) => f.value && f.value !== last.value);
        return prior ? { answer: prior.value, citations: [prior.source.id] } : empty();
      }
      if (first.value === last.value) return empty();
      return {
        answer: `Kickoff moved from ${first.value} to ${last.value}.`,
        citations: [...new Set([first.source.id, last.source.id])],
      };
    }
    return { answer: last.value, citations: [last.source.id] };
  }
  const relative = /\b(before|after)\b/.test(prompt);
  const compare = relative || /\b(late|early|on time|ahead|behind|compared)\b/.test(prompt);
  if (!compare && !due.test(prompt) && !actual.test(prompt)) return empty();
  const subjectsInPrompt = subjectWords(question);
  if (!subjectsInPrompt.length) return empty();
  const matches = all.filter((f) => {
    const [subject, outgoing] = f.clause.split(
      /\b(?:(?:did not|didn['’]t) go out|(?:never )?went out)\b/i,
    );
    if (outgoing !== undefined && subject) {
      const nounPhrase = subject
        .trim()
        .toLowerCase()
        .replace(/^(?:the|a|an|our|their) /, "");
      return nounPhrase === subjectsInPrompt.join(" ");
    }
    const words = new Set(subjectWords(f.clause));
    return subjectsInPrompt.every((word) => words.has(word));
  });
  const deadline = latest(matches.filter((f) => f.topic === "due"));
  const delivery = latest(supportedFacts(matches.filter((f) => f.topic === "actual")));
  if (!compare) {
    const selected = due.test(prompt) ? deadline : delivery;
    return selected ? { answer: selected.value, citations: [selected.source.id] } : empty();
  }
  if (
    !deadline ||
    !delivery ||
    (instant(deadline.source.recordedAt) ?? "") > (instant(delivery.source.recordedAt) ?? "")
  )
    return empty();
  const days = (Date.parse(delivery.value) - Date.parse(deadline.value)) / 86400000;
  const delta =
    days === 0
      ? "on time"
      : `${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} ${days > 0 ? "late" : "early"}`;
  return {
    answer: relative
      ? days === 0
        ? "on"
        : days < 0
          ? "before"
          : "after"
      : `Due ${deadline.value}, delivered ${delivery.value} (${delta}).`,
    citations: [...new Set([deadline.source.id, delivery.source.id])],
  };
}
