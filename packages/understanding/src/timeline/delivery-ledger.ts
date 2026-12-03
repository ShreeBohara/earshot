import { findDates } from "../normalize";
import type { TimelineSource } from "./index";
import { sameTimelineInstant, timelineInstant } from "./instant";

type Kind =
  | "due"
  | "withdrawal"
  | "dispatch"
  | "receipt"
  | "proposal"
  | "response"
  | "condition"
  | "location"
  | "request";
interface Entry {
  item: string;
  kind: Kind;
  value: string;
  row: TimelineSource;
  method?: string;
  actor?: string;
  recipient: string;
}

const empty = () => ({ answer: null, citations: [] as string[] });
const answered = (answer: string, ...entries: Entry[]) => ({
  answer,
  citations: [...new Set(entries.map((e) => e.row.id))],
});

function noun(raw: string) {
  const text = raw
    .trim()
    .toLowerCase()
    .replace(/^(?:the|a|an|our|their) /, "");
  return /^[a-z][a-z-]*(?: [a-z][a-z-]*){0,4}$/.test(text) ? text : "";
}

function mentions(text: string, item: string) {
  return new RegExp(`\\b${item}\\b`, "i").test(text);
}

function referenced(text: string, items: Set<string>) {
  const full = [...items].filter((item) => mentions(text, item));
  if (full.length) return full;
  return [...items].filter((item) => {
    const head = item.split(" ").at(-1) ?? item;
    if (!mentions(text, head)) return false;
    // The head alone is an alias. A separately qualified noun with the same
    // head (e.g. "the staffing plan") refers to another item.
    return !new RegExp(`\\b(?:the|their|our|a|an) [a-z-]+ ${head}\\b`, "i").test(text);
  });
}

// Scheduling normalization looks forward. A reported past action with a named
// month and day instead uses an elapsed date in the recording year. A future month/day needs an explicit year.
function reportedDay(text: string, day: string, recordedAt: string) {
  const today = recordedAt.slice(0, 10);
  if (day <= today) return day;
  if (
    !/^(?:on )?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* [0-9]{1,2}(?:st|nd|rd|th)?$/i.test(
      text.trim(),
    )
  )
    return "";
  const monthDay = day.slice(4);
  const past = today.slice(0, 4) + monthDay;
  return past <= today && new Date(past).toISOString().startsWith(past) ? past : "";
}

function actorBefore(prefix: string) {
  const subject = prefix
    .trim()
    .split(/\b(?:says|said|confirmed) /i)
    .at(-1)
    ?.replace(/^(?:the|their) /i, "");
  return subject && /^[a-z][a-z'-]*(?: [a-z][a-z'-]*){0,4}$/i.test(subject)
    ? subject.toLowerCase()
    : undefined;
}

function ledger(rows: readonly TimelineSource[]) {
  const entries: Entry[] = [];
  const items = new Set<string>();
  for (const row of rows) {
    let focus = "";
    const text =
      row.text
        .replace(/\s+/g, " ")
        .match(/[^.!?;]+[.!?;]?/g)
        ?.filter((sentence) => !sentence.endsWith("?"))
        .join(" ") ?? "";

    // A list introduced by a promise shares its actor across coordinated items.
    const list = /\b([A-Z][\w'-]*) promised [^:.!?]+:/u.exec(text);
    const sentences = (list ? text.slice(list.index + list[0].length) : text).split(/[.!?;]/);
    for (const sentence of sentences) {
      const clauses = list
        ? sentence.split(/ and /i)
        : sentence.split(/,? (?:but |and (?=named\b))/i);
      for (const original of clauses) {
        const clause = original.trim();
        if (
          !clause ||
          /\b(?:asked|wondered|questioned|unclear|unknown|whether|who|if|maybe|might|unless)\b/i.test(
            clause,
          )
        )
          continue;
        const dates = findDates(clause, row.recordedAt, "UTC");
        const certain = dates.filter((d) => d.certain && d.readings.length === 1);
        const values = [...new Set(certain.map((d) => d.readings[0]))];
        const day = values.length === 1 ? (values[0] ?? "") : "";
        const clean = certain.reduceRight(
          (s, d) => `${s.slice(0, d.start)}#${s.slice(d.end)}`,
          clause,
        );
        const add = (
          kind: Kind,
          raw: string,
          value = day,
          method = "",
          actor = "",
          recipient = "",
        ) => {
          const name = noun(raw);
          const matches = referenced(name, items);
          if (!name || matches.length > 1) return;
          const item = items.has(name)
            ? name
            : matches.length === 1 && name.split(" ").length === 1
              ? matches[0]
              : name;
          if (!item) return;
          focus = item;
          items.add(item);
          entries.push({
            item,
            kind,
            value,
            row,
            method,
            actor,
            recipient: recipient.toLowerCase(),
          });
        };
        const known = referenced(clause, items);
        if (known.length === 1) focus = known[0] ?? "";
        else if (known.length > 1) focus = "";
        const withdrawn =
          /\b(?:withdrew|withdrawn|cancelled|canceled|rescinded|revoked|declined)\b/i.test(clause);
        const noDeadline =
          /\b(?:do not|don['’]t|no longer) have (?:a |an |any )?(?:firm |set )?(?:deadline|due date)\b|\b(?:has|have) no (?:deadline|due date)\b/i.test(
            clause,
          );
        // A rejected deliverable or design choice says nothing about its date.
        const rejectionTarget =
          /\b(?:withdrew|cancelled|canceled|rescinded|revoked|declined) (?:the |a |our |their )?([^,;:.!?]+)/i.exec(
            clean,
          )?.[1];
        const scheduleTarget =
          rejectionTarget &&
          (/^(?:# )?(?:deadline|date|schedule|due date|pickup date)\b/i.test(rejectionTarget) ||
            [...items].some((item) =>
              [item, item.split(" ").at(-1)].some(
                (alias) =>
                  alias &&
                  new RegExp(`^${alias} (?:deadline|date|schedule)\\b`, "i").test(rejectionTarget),
              ),
            ) ||
            /^(?:proposed |suggested |revised )?(?:date|deadline)\b/i.test(rejectionTarget));
        const withdrawnSchedule =
          withdrawn &&
          (scheduleTarget ||
            /\b(?:date|deadline|schedule) (?:has been |was |is )?(?:withdrawn|cancelled|canceled|rescinded|revoked|declined)\b/i.test(
              clean,
            ));
        if ((withdrawnSchedule || (noDeadline && known.length === 1)) && focus) {
          add("withdrawal", focus, "");
          if (/declined/i.test(clause))
            add(
              "response",
              focus,
              "declined",
              "",
              actorBefore(clean.slice(0, clean.toLowerCase().indexOf("declined"))),
            );
          continue;
        }
        const offer = /\boffered (.+?)(?: too| as well|$)/i.exec(clean);
        if (offer?.[1]) {
          const item = noun(offer[1]);
          if (item) items.add(item);
        }
        const suggestion = /\b(?:proposed|suggested) # for (.+)$/i.exec(clean);
        if (suggestion?.[1]) {
          add("proposal", suggestion[1], day, "", actorBefore(clean.slice(0, suggestion.index)));
          continue;
        }
        if (focus && /\b(?:would check|deferred|would get back)\b/i.test(clean)) {
          add("response", focus, "deferred", "", /^(?:the )?([\w'-]+) /i.exec(clean)?.[1]);
          continue;
        }
        if (
          focus &&
          /\b(?:agreed|would)\b.*\b(?:pick|choose|set) (?:a|the) (?:day|date) after (.+)/i.test(
            clause,
          )
        ) {
          const event = noun(clause.split(/\bafter /i).at(-1) ?? "");
          if (event) add("condition", focus, event);
          continue;
        }
        if (
          /\b(?:if|maybe|might|never|not|no longer|could|possibly|unless)\b|n['’]t\b/i.test(clean)
        ) {
          if (focus && /\b(?:sent|shipped|delivered|arrived|received)\b/i.test(clean))
            add(/\b(?:arrived|received)\b/i.test(clean) ? "receipt" : "dispatch", focus, "");
          continue;
        }
        const commitment =
          /\b([\w'-]+) (?:will|agreed to|promised to|committed to) (?:email(?:ing)?|send(?:ing)?|deliver(?:ing)?|ship(?:ping)?|submit(?:ting)?|provid(?:e|ing)) (.+?) by #/i.exec(
            clean,
          );
        const listed = list && /^(.+?) by #/i.exec(clean);
        const due = /^(.+?) (?:is due|was due|can wait until|is now due)(?: on| by)? #/i.exec(
          clean.split(":").at(-1)?.trim() ?? "",
        );
        if (commitment?.[2]) {
          const [item, recipient] = commitment[2].split(/ to /i);
          if (item) add("due", item, day, "", commitment[1], recipient);

          continue;
        }
        if (listed?.[1]) {
          add("due", listed[1], day, "", list?.[1]);
          continue;
        }
        if (due?.[1]) {
          add("due", due[1], day, /can wait until|now due|revised/i.test(clean) ? "revision" : "");
          continue;
        }
        if (
          focus &&
          /\b(?:revised|rescheduled|extended|withdrew)\b.*\b(?:deadline|date)\b|\bdeadline (?:changed|moved)\b/i.test(
            clean,
          )
        ) {
          add("due", focus, "", "revision");
          continue;
        }
        if (focus && /\bnamed # as the (?:pickup|delivery|due) date/i.test(clean)) {
          add("due", focus, day, "pickup");
          continue;
        }
        const assertion = clean.split(/\bconfirmed /i).at(-1) ?? clean;
        const held = / is (?:still )?(?=with |in (?:our|the) office)/i.exec(assertion);
        if (held) {
          const place = assertion.slice(held.index + held[0].length).split(/ now\b| #/i)[0] ?? "";
          add(
            "location",
            assertion.slice(0, held.index),
            /^in (?:our|the) office$/i.test(place) ? "in office" : place,
          );
          continue;
        }
        if (
          focus &&
          /\b(?:want|requested) (?:the )?(.+?) (?:enlarged|bigger|larger)$/i.test(clean)
        ) {
          add(
            "request",
            focus,
            noun(
              clean
                .replace(/^.*?\b(?:want|requested) /i, "")
                .replace(/ (?:enlarged|bigger|larger)$/i, ""),
            ),
          );
          continue;
        }
        const passive =
          / (went out|left (?:[\w'’-]+ ){1,5}outbox|was emailed|was sent|was shipped|was received|arrived)(?= |$)/i.exec(
            assertion,
          );
        const active =
          /\b(picked up|picked it up|collected|received|signed for|attached|sent|emailed|shipped|delivered|submitted)\b\s*(.*)/i.exec(
            clean,
          );
        if (
          /\b(?:will|would|might|should|must|plans? to|to be|expected|scheduled|promised)\b|\b(?:by|before|after) #/i.test(
            clean,
          )
        )
          continue;
        let verb = passive?.[1] ?? active?.[1];
        if (!verb) continue;
        verb = verb.toLowerCase();
        const object =
          (passive ? assertion.slice(0, passive.index) : undefined) ??
          active?.[2]?.split(/ (?:on|at|this|yesterday|today|when|to)\b|,|#/i)[0] ??
          "";
        // English allows either "sent the proof to Ada Lane" or "sent Ada
        // Lane the proof". Keep that recipient alongside the item.
        const doubleObject =
          active && /^(?:sent|emailed|shipped|delivered)$/.test(verb)
            ? /^([A-Z][\w'-]*(?: [A-Z][\w'-]*){0,3}) (?:the|a|an|our) (.+)$/.exec(object)
            : null;
        const directRecipient = /^(?:sent|emailed|shipped|delivered)$/.test(verb)
          ? active?.[2]
              ?.split(/\b(?:and|but|then)\b/i)[0]
              ?.match(/\bto ([A-Z][\w'-]*(?: [A-Z][\w'-]*){0,3})(?= on | at | #|$)/)?.[1]
          : undefined;
        const raw =
          doubleObject?.[2] ??
          (verb === "picked it up" || /^(?:it|this|that)$/i.test(object) ? focus : object);
        const receipt = /collected|picked|received|arrived|signed/.test(verb);
        const method = /collected|picked/.test(verb)
          ? "pickup"
          : /signed/.test(verb)
            ? "signature"
            : /email|attached/.test(verb)
              ? "email"
              : /shipped/.test(verb)
                ? "ship"
                : /submitted/.test(verb)
                  ? "submit"
                  : "";
        // Bind a named sender only when the verb has an explicit personal subject.
        const actor = active && !passive ? actorBefore(clean.slice(0, active.index)) : undefined;
        const eventDay = reportedDay(certain.at(-1)?.text ?? "", day, row.recordedAt);
        if (dates.length && !eventDay) continue;
        add(
          receipt ? "receipt" : "dispatch",
          raw,
          eventDay,
          method,
          actor,
          doubleObject?.[1] ?? directRecipient,
        );
      }
    }
  }
  return { entries, items };
}

function supported(entries: Entry[], revision = false) {
  const last = entries.at(-1);
  if (!last?.value) return;
  if (!revision && entries.some((e) => e.value !== last.value)) return;
  return last;
}

export function answerDeliveryLedger(
  rows: readonly TimelineSource[],
  prompt: string,
): { answer: string | null; citations: string[] } | undefined {
  const q = prompt.toLowerCase();
  if (/\b(?:kickoff|kick-off|budget|stage)\b/.test(q)) return;
  const { entries, items } = ledger(rows);
  const proposalResponse = q.includes("respond") && q.includes("proposed");
  const timingQuery =
    (/when did|which date|what date|how did|sign for|who agreed|what day|before,? on,? or after/.test(
      q,
    ) ||
      proposalResponse) &&
    /send|email|ship|deliver|suggest|propos|sign for|collect|pickup|due|receiv/.test(q);
  if (!entries.length) return timingQuery ? empty() : undefined;
  const named = referenced(q, items);
  const owner = /\b([A-Z][a-zA-Z-]*(?: [A-Z][a-zA-Z-]*){0,3})['’]s /
    .exec(prompt)?.[1]
    ?.replace(/^(?:Was|Were|Did|Is|Has) /, "")
    .toLowerCase();
  const possessedPhrase = q.split(/['’]s /)[1] ?? "";
  const possessiveVerb = / (?:sent|emailed|shipped|received|delivered)\b/.exec(possessedPhrase);
  const possessiveItem = possessiveVerb && possessedPhrase.slice(0, possessiveVerb.index);
  if (
    owner &&
    possessiveItem &&
    !items.has(possessiveItem) &&
    ![...items].some((item) => item.split(" ").at(-1) === possessiveItem)
  )
    return empty();
  const ownerNamesItem = named.some((item) =>
    [item, item.split(" ").at(-1)].some(
      (alias) => alias && new RegExp(`^${alias}\\b`).test(possessedPhrase),
    ),
  );
  const recipient = owner && ownerNamesItem ? owner : undefined;
  const recipientMatches = (e: Entry) => !recipient || e.recipient === recipient;
  // Preserve explicit noun modifiers: "the staffing plan" cannot be shortened
  // to "plan" when all evidence is about the wiring plan.
  const explicit =
    /\b(?:for|about|regarding|send|email|ship|receive|collect) (?:the |our |their )([a-z-]+(?: [a-z-]+){0,3}?)(?=\s+(?:by|on|before|after|at|deadline|pickup|date)\b|[?.,:]|$)/i.exec(
      q,
    )?.[1];
  if (
    explicit &&
    !["date", "day", "pickup", "proposed", "deadline"].some((word) => mentions(explicit, word)) &&
    !items.has(explicit) &&
    ![...items].some((item) => item.split(" ").at(-1) === explicit) &&
    timingQuery
  )
    return empty();
  if (
    !named.length &&
    [...items].some((item) => mentions(q, item.split(" ").at(-1) ?? item)) &&
    timingQuery
  )
    return empty();
  const did = /\bdid /.exec(q);
  const afterDid = did ? q.slice(did.index + did[0].length) : "";
  const queriedAction =
    / (?:actually )?(?:suggest|propose|respond|sign|send|email|ship|submit|collect)\b/.exec(
      afterDid,
    );
  const askedActor = queriedAction
    ? afterDid.slice(0, queriedAction.index).replace(/^(?:the|their) /, "")
    : undefined;
  const actorMatches = (e: Entry) => !askedActor || e.actor?.toLowerCase() === askedActor;
  const byKind = (kind: Kind) =>
    entries.filter(
      (e) => e.kind === kind && recipientMatches(e) && (!named.length || named.includes(e.item)),
    );
  const oneItem = (es: Entry[]) => new Set(es.map((e) => e.item)).size === 1;
  const choice = (es: Entry[]) => (oneItem(es) && es[0] ? answered(es[0].item, es[0]) : empty());
  const shortValue = (e: Entry | undefined) => (e?.value ? answered(e.value, e) : empty());
  const shortDate = (e: Entry | undefined) => {
    if (!e?.value) return empty();
    const formatted = /month and day/.test(q)
      ? new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" }).format(
          new Date(e.value),
        )
      : e.value;
    return answered(formatted, e);
  };
  if (/\b(?:reached|arrived).*\bfirst\b/.test(q)) {
    if (named.length < 2) return empty();
    const receipts = named.map((item) =>
      supported(byKind("receipt").filter((e) => e.item === item)),
    );
    if (receipts.some((e) => !e)) return empty();
    const sorted = receipts
      .filter((e): e is Entry => !!e)
      .sort((a, b) => a.value.localeCompare(b.value));
    const first = sorted[0];
    return first && first.value !== sorted[1]?.value ? answered(first.item, ...sorted) : empty();
  }
  if (/\b(?:put a date|firm date|lost its deadline|sign for)\b/.test(q))
    return choice(
      byKind(q.includes("lost") ? "withdrawal" : q.includes("sign for") ? "receipt" : "due").filter(
        (e) => !q.includes("sign for") || (e.method === "signature" && actorMatches(e)),
      ),
    );
  if (/what (?:was|is) due on/.test(q)) {
    const ref = rows.at(-1);
    const date = ref && findDates(q, ref.recordedAt, "UTC")[0]?.readings[0];
    const active = byKind("due").filter((e) => deadline(e.item) === e && e.value === date);
    return choice(active);
  }
  function deadline(item: string) {
    const history = entries.filter(
      (e) =>
        e.item === item && recipientMatches(e) && (e.kind === "due" || e.kind === "withdrawal"),
    );
    if (/original|first promise/.test(q)) {
      const first = history.find((e) => e.kind === "due");
      return history.some(
        (e) =>
          first &&
          sameTimelineInstant(e.row.recordedAt, first.row.recordedAt) &&
          e.value !== first.value,
      )
        ? undefined
        : first;
    }
    const last = history.at(-1);
    if (last?.kind !== "due") return;
    if (
      history.some(
        (e) =>
          sameTimelineInstant(e.row.recordedAt, last.row.recordedAt) &&
          (e.kind !== last.kind || e.value !== last.value),
      )
    )
      return;
    if (
      /revised|replaced/.test(q) &&
      last.method !== "revision" &&
      !history.slice(0, -1).some((e) => e.kind === "withdrawal")
    )
      return;
    if (
      last.method !== "revision" &&
      history.some((e) => e.kind === "due" && e.value !== last.value) &&
      !history.some((e) => e.kind === "withdrawal")
    )
      return;
    return last;
  }
  if (
    ((q.includes("how many ") && q.includes("days")) || q.includes("how late")) &&
    /elapsed|separated|to (?:its |the )?arrival|between/.test(q)
  ) {
    const sent = byKind("dispatch"),
      received = byKind("receipt");
    const a = oneItem(sent) && supported(sent),
      b = oneItem(received) && supported(received);
    if (!a || !b || b.value < a.value) return empty();
    if (a.item !== b.item) {
      // Two items can be compared only when the question binds each to its own
      // event, e.g. "invoice dispatch and manifest pickup".
      const comparison = q.split(/\b(?:separated|between) /)[1] ?? "";
      const [left, right] = comparison.split(/ (?:dispatch|sending|shipment) and /);
      const arrival = right && / (?:pickup|receipt|arrival)\b/.exec(right);
      const outbound = left ? referenced(left, items) : [];
      const inbound = right && arrival ? referenced(right.slice(0, arrival.index), items) : [];
      if (
        outbound.length !== 1 ||
        outbound[0] !== a.item ||
        inbound.length !== 1 ||
        inbound[0] !== b.item
      )
        return empty();
    }
    return answered(String((Date.parse(b.value) - Date.parse(a.value)) / 86400000), a, b);
  }
  if (q.includes("how did ") && / (?:get|receive) /.test(q) && named.length) {
    const receiver = /\bhow did (?:the |their )?([a-z-]+(?: [a-z-]+){0,2}?) (?:get|receive) /.exec(
      q,
    )?.[1];
    const held = byKind("location");
    const es = byKind("receipt").filter((e) => {
      if (!receiver || !e.method || e.method === "signature") return false;
      if (e.actor === receiver || e.recipient === receiver) return true;
      // A pronoun inherits the holder only from the same item and utterance.
      return (
        e.actor === "they" &&
        held.some(
          (location) =>
            location.item === e.item &&
            location.row.id === e.row.id &&
            location.value.toLowerCase().replace(/^with (?:the |their )?/, "") === receiver,
        )
      );
    });
    const e = es[0];
    return oneItem(es) && e?.method && es.every((x) => x.method === e.method)
      ? answered(e.method, e)
      : empty();
  }
  if (proposalResponse) return shortValue(supported(byKind("response").filter(actorMatches), true));
  if (/had to happen before/.test(q)) return shortValue(supported(byKind("condition")));
  if (q.includes("part") && /bigger|larger|enlarged/.test(q))
    return shortValue(supported(byKind("request")));
  if (/\bwhere was\b|still in the office/.test(q) && named.length)
    return shortValue(supported(byKind("location"), true));
  if (/\bsuggest|propos/.test(q) && /which date|what date/.test(q))
    return shortDate(supported(byKind("proposal").filter(actorMatches)));
  if (/pickup (?:day|date)/.test(q) && /name|agree/.test(q))
    return shortDate(supported(byKind("due").filter((e) => e.method === "pickup")));
  if (named.length > 1 && /before,? on,? or after|when did|current deadline/.test(q))
    return empty();
  if (named.length !== 1 || !named[0]) return;
  const item = named[0];
  const due = deadline(item);
  const sentEvents = (receipt: boolean) => {
    const method = /\bship(?:ped)?\b/.test(q)
      ? "ship"
      : /\bemail(?:ed)?\b/.test(q)
        ? "email"
        : /\bsubmit(?:ted)?\b/.test(q)
          ? "submit"
          : "";
    return byKind(receipt ? "receipt" : "dispatch").filter(
      (e) => actorMatches(e) && (!method || method === e.method),
    );
  };
  if (/before,? on,? or after|how (?:many days )?late/.test(q)) {
    const relevant = sentEvents(/arriv|receiv|collect/.test(q));
    const event = supported(relevant);
    if (event && due && event.recipient !== due.recipient) return empty();
    if (
      !event ||
      !due?.value ||
      (timelineInstant(due.row.recordedAt) ?? "") > (timelineInstant(event.row.recordedAt) ?? "")
    )
      return empty();
    const days = (Date.parse(event.value) - Date.parse(due.value)) / 86400000;
    return answered(
      /late/.test(q) ? String(Math.max(0, days)) : days < 0 ? "before" : days > 0 ? "after" : "on",
      due,
      event,
    );
  }
  if (/\bwho\b.*\b(?:promised|agreed|committed|was to)\b/.test(q)) {
    const candidates = byKind("due").filter((e) => {
      if (!e.actor) return false;
      const dates = findDates(q, e.row.recordedAt, "UTC");
      return (
        !dates.length ||
        (dates.length === 1 && dates[0]?.certain && dates[0].readings.includes(e.value))
      );
    });
    const first = candidates[0];
    return first?.actor && candidates.every((e) => e.actor === first.actor)
      ? answered(first.actor, first)
      : empty();
  }
  if (!due && byKind("withdrawal").length && /deadline|due date/.test(q)) return empty();
  if (/revised due date|date replaced|current deadline/.test(q)) return shortDate(due);
  if (/time of day/.test(q) && /emailed|sent|received|collected/.test(q)) return empty();
  if (
    /what day|when did|pickup date/.test(q) &&
    /\b(?:pickup|collect|receive|arrive|send|email|ship)\b/.test(q)
  ) {
    return shortDate(supported(sentEvents(/pickup|collect|receive|arrive/.test(q))));
  }
  return undefined;
}
