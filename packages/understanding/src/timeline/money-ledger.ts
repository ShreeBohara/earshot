import { findAmounts } from "../normalize/amounts";
import type { TimelineSource } from "./index";
import { sameTimelineInstant } from "./instant";

type Kind = "request" | "quote" | "approval" | "expense";
type Fact = {
  kind: Kind;
  subject: Set<string>;
  namedLine: Set<string> | null;
  clause: string;
  source: TimelineSource;
  currency: string | null;
  value: number | null;
  change: -1 | 0 | 1;
  denied: boolean;
};

const approval =
  /\b(approv\w*|authori[sz]\w*|signed|clear(?:ed|ance)?|ceiling|limit|allocation|budget)\b/i;
const request = /\b(request\w*|ask(?:ed|ing)?|wants?|floated|proposed)\b/i;
const expense = /\b(spent|paid|cost|expense|spend|expenditure)\b/i;
const quoted = /\bquot(?:e|ed|ation)\b/i;
const revoked =
  /\b(rescind\w*|revok\w*|withdr\w*|cancel\w*|no approved|nothing was approved|isn't approved|wasn't approved|not approved|did not approve|didn't approve|declined|denied|rejected)\b/i;
const negated =
  /\b(?:never|not|no longer|hasn't|haven't|didn't|wasn't|weren't|isn't|aren't|yet to) (?:been |yet |actually )*(?:sign|approv|authori[sz]|clear)\w*|\bwithout (?:an? )?(?:approval|authorization|signature)\b/i;
const uncertainApproval =
  /\b(?:pending|awaiting|seeking|sought|needs?|awaits?|requires?|considering|expected|asked|hoping|requested|reported|claimed|rumou?red|heard|alleged|consider|suggested)\b|\b(?:may|might|can|will|could|should|would|to) (?:be )?(?:approve|sign|authori[sz]e|clear)\w*\b/i;
const change =
  /\b(top[- ]?up|topped up|additional|increased by|raised by|reduced by|cut by|another)\b/i;
const noise = new Set(
  "a an the on for to and by at as from of in is it s its with was were has had have they that this now today their our we signed off approval approved budget authorization authorised authorized funds funding pot allocation entire request requested asks asking wants want quote quoted clearance cleared revised replacement new first original initially amount value limit raised reduced cut ceiling line dollar dollars euro euros pounds sterling canadian us usd eur gbp cad money thousand million digits code number give me what how much current separate actually positive than higher lower increase decrease another additional increased topped up cost spent paid".split(
    " ",
  ),
);

function words(text: string) {
  return new Set(
    (text.toLowerCase().match(/[a-z]+/g) ?? [])
      .map((word) => {
        if (word.startsWith("install")) return "install";
        return word.length > 4 && word.endsWith("s") ? word.slice(0, -1) : word;
      })
      .filter((word) => !noise.has(word)),
  );
}

function overlap(a: Set<string>, b: Set<string>) {
  return [...a].filter((word) => b.has(word)).length;
}

function extract(source: TimelineSource): Fact[] {
  const facts: Fact[] = [];
  let previous = "";
  let lastCurrency: string | null = null;
  const text = source.text.replace(/’/g, "'").replace(/Canadian[- ]dollars?|\bCAD\b/gi, " CAD ");
  const clauses = text
    .split(/(?<=[!?])|\.(?!\d)/)
    .filter((sentence) => !sentence.trimEnd().endsWith("?"))
    .flatMap((sentence) =>
      sentence.split(
        /;|\bout of (?:the )?(?=\d|one|two|three|four|five|six|seven|eight|nine|ten)/i,
      ),
    );
  for (const clause of clauses) {
    if (/^\s*(?:did|does|would|could|has|have|was|were|is|are|what|who|whether)\b/i.test(clause))
      continue;
    const canadian = /\bCAD\b/.test(clause);
    if (canadian && /\bUSD\b|US dollars/i.test(clause)) continue;
    const normalized = clause.replace(/\bCAD\b/g, "USD");
    const amounts = findAmounts(normalized).filter(
      (amount) => amount.currency || (lastCurrency && !amount.bare && approval.test(clause)),
    );
    const amount = amounts[0];
    const denied = revoked.test(clause) || negated.test(clause);
    const kind: Kind | undefined = expense.test(clause)
      ? "expense"
      : request.test(clause) && !/\b(signed|approved|cleared)\b/i.test(clause)
        ? "request"
        : approval.test(clause)
          ? "approval"
          : quoted.test(clause)
            ? "quote"
            : undefined;
    if (
      kind === "expense" &&
      (!/\b(spent|paid|cost|expense|expenditure)\b/i.test(clause) ||
        /\b(plans?|planning|expects?|expected|estimated?|projected|forecast|will|would|to be|might|anticipated|proposed|quoted|not|never)\b|n['’]t\b/i.test(
          clause,
        ))
    )
      continue;
    // A budget can be an estimate or an unsigned planning figure.
    if (
      kind === "approval" &&
      !denied &&
      (uncertainApproval.test(clause) ||
        !/\b(approved|authorized|authorised|signed|cleared|approval|authorization|authorisation|raised|reduced|cut|replacement (?:\w+ ){0,4}limit)\b/i.test(
          clause,
        ))
    )
      continue;
    if (kind && (amount || denied) && !/\b(might|maybe|if|would|could|estimated)\b/i.test(clause)) {
      const withoutAmount = amount
        ? `${normalized.slice(0, amount.start)} ${normalized.slice(amount.end)}`
        : normalized;
      const linePattern =
        kind === "expense" ? /\b(?:on|for) (?:the )?([^,]+)/i : /\bfor (?:the )?([^,]+)/i;
      const namedLine = withoutAmount
        .match(linePattern)?.[1]
        ?.split(
          /\band (?:the|we|they)|\b(?:after|before|despite|even though|today|yesterday)\b/i,
        )[0]
        ?.trim();
      const topic = namedLine || withoutAmount;
      const contextual =
        /\b(they're|they are|it|that one)\b/i.test(topic) || expense.test(topic)
          ? `${previous} ${topic}`
          : topic;
      const currency: string | null = canadian ? "CAD" : (amount?.currency ?? lastCurrency);
      facts.push({
        kind,
        clause,
        namedLine: namedLine ? words(namedLine) : null,
        source,
        subject: words(contextual),
        value: denied || amount?.ambiguous || amounts.length !== 1 ? null : (amount?.value ?? null),
        currency,
        change:
          kind !== "approval" || !change.test(clause)
            ? 0
            : /\b(?:cut|reduced) by/i.test(clause)
              ? -1
              : 1,
        denied,
      });
      if (amount?.currency) lastCurrency = currency;
    }
    if (!/\b(they|it)\b/i.test(clause) && clause.trim()) previous = clause;
  }
  return facts;
}

const empty = () => ({ answer: null, citations: [] as string[] });

export function answerMoneyLedger(
  rows: readonly TimelineSource[],
  prompt: string,
): { answer: string | null; citations: string[] } | undefined {
  const code =
    prompt.match(/\b(USD|CAD|GBP|EUR)\b/i)?.[1]?.toUpperCase() ??
    (/Canadian dollars?/i.test(prompt)
      ? "CAD"
      : /US dollars?|\$/i.test(prompt)
        ? "USD"
        : /euros?|€/i.test(prompt)
          ? "EUR"
          : /pounds?|£/i.test(prompt)
            ? "GBP"
            : undefined);
  // A declined portion has its own amount. Neither a request nor the approved
  // balance establishes how much was declined without an explicit allocation.
  if (
    /\b(reject(?:ed)?|declin(?:e|ed)|den(?:y|ied)|refus(?:e|ed)|turned down|disallow(?:ed)?)\b/i.test(
      prompt,
    ) &&
    /\b(?:how much|amount|part|portion|share|fraction|sum|figure|value|USD|GBP|CAD|EUR)\b/i.test(
      prompt,
    )
  )
    return empty();
  const yesNo = /yes or no/i.test(prompt);
  if (
    (!code && !yesNo && !/\b(how much|amount|budget|funds|ceiling)\b/i.test(prompt)) ||
    /\b(who|whose|when|which department|which organizational|date)\b/i.test(prompt)
  )
    return;
  if (
    /\b(percentage|percent|why|risk|predict|stage|kickoff|deadline|probability|how likely|before tax|after tax)\b/i.test(
      prompt,
    )
  )
    return empty();
  if (
    !code &&
    !yesNo &&
    !/\b(unused|unspent|spent|paid|combined|top[- ]?up|delta|increase|decrease|higher|lower|request|quoted)\b/i.test(
      prompt,
    )
  )
    return;
  if (yesNo && !approval.test(prompt)) return;
  if (
    yesNo &&
    /\b(?:above|below|under|over|at least|at most|greater|less|more|exceed|reached|request(?:ed)?|ask(?:ed)?|report(?:ed)?|claim(?:ed)?|say|believe|suggest)\b/i.test(
      prompt,
    )
  )
    return empty();
  // Negative and hypothetical questions do not ask for the ordinary approval state.
  if (yesNo && /\b(?:not|never|without|if|ever|could|would|should|can)\b|n['’]t\b/i.test(prompt))
    return empty();
  if (
    /\b(?:for|of) [a-z-]+ and (?:the )?[a-z-]+(?:\?|\.|,)/i.test(prompt) &&
    !/\b(?:total|sum|combined)\b/i.test(prompt)
  )
    return empty();
  const ordered = prompt.match(/\b([a-z][a-z-]*) first and ([a-z][a-z-]*) second\b/i);
  const aggregate = prompt.match(
    /\b(?:total|combined|sum)\b[^?;:]*?\b(?:for|across|of) (?:the )?([a-z][a-z-]*) and (?:the )?([a-z][a-z-]*)\b/i,
  );
  const pair = ordered ?? aggregate;
  if (pair && code) {
    const [left, right] = pair.slice(1).map((subject, index) => {
      const other = words(pair[index === 0 ? 2 : 1] ?? "");
      // The second named line can qualify the first ("hardware" and "hardware support").
      // Keep rows that explicitly identify this line even when they mention the other.
      const own = words(subject);
      const distinct = rows.filter((row) => {
        const facts = extract(row);
        return (
          !facts.some((f) => overlap(f.subject, other) > 0) ||
          (index === 1 && facts.some((f) => overlap(f.subject, own) > 0))
        );
      });
      return answerMoneyLedger(distinct, `Current signed ${subject} in ${code}`);
    });
    if (
      !left?.answer ||
      !right?.answer ||
      left.citations.some((id) => right.citations.includes(id))
    )
      return empty();
    const value = ordered
      ? `${left.answer} / ${right.answer}`
      : `${code} ${Number(left.answer.split(" ")[1]) + Number(right.answer.split(" ")[1])}`;
    return { answer: value, citations: [...left.citations, ...right.citations] };
  }
  if (
    /\b(equivalent|exchange|convert|respectively|first and|and (?:who|why|when|what|which))\b/i.test(
      prompt,
    )
  )
    return empty();
  // An indirect statement or a request for approval is a different question
  // from the amount an approver actually signed.
  if (
    /\b(?:what|which|how much)\b[^?]*?\b(?:report|claim|say|recommend|recommendation|believe)\b/i.test(
      prompt,
    )
  )
    return empty();
  const facts = rows.flatMap(extract);
  if (!facts.length) return (code || yesNo) && approval.test(prompt) ? empty() : undefined;
  if (new Set(rows.map((row) => row.accountId)).size > 1) return empty();
  const q = words(prompt);
  const unused = /\b(unused|unspent|left over|remaining after)\b/i.test(prompt);
  const delta =
    /\b(higher|lower|difference|increase|decrease|how (?:many|much).{0,40}(?:cut|raise|drop))\b/i.test(
      prompt,
    );
  const kind: Kind =
    unused || delta
      ? "approval"
      : expense.test(prompt)
        ? "expense"
        : /\bactually clear|actually approve|signed|authorized|approval|approved|ceiling/i.test(
              prompt,
            )
          ? "approval"
          : quoted.test(prompt)
            ? "quote"
            : request.test(prompt)
              ? "request"
              : "approval";
  const candidates = facts.filter((f) => f.kind === kind);
  // Select the subject before folding its history. A generic query cannot choose among lines.
  const strength = (fact: Fact) => overlap(q, fact.subject);
  const best = Math.max(0, ...candidates.map(strength));
  const anchor = candidates.findLast((f) => strength(f) === best);
  if (!anchor || !best) return empty();
  // Keep adjacent subject qualifiers. "Executive travel" cannot borrow an
  // approval for "staff travel" just because the noun "travel" appears in both.
  if (anchor.namedLine) {
    const framing = new Set([
      "the",
      "for",
      "separate",
      "signed",
      "approved",
      "authorized",
      "original",
      "revised",
      "current",
      "latest",
      "held",
      "much",
      "was",
      "is",
      "did",
      "on",
      "of",
      "and",
      "to",
      "about",
      "in",
      "my",
      "our",
      "completed",
      "the",
    ]);
    const tokens = prompt.toLowerCase().match(/[a-z]+/g) ?? [];
    const sourceWords = words(anchor.source.text);
    for (let i = 1; i < tokens.length; i++) {
      const subject = tokens[i] ?? "";
      const modifier = tokens[i - 1] ?? "";
      const first = words(modifier);
      if (
        overlap(words(subject), anchor.namedLine) > 0 &&
        !framing.has(modifier) &&
        first.size &&
        !overlap(first, sourceWords)
      )
        return empty();
    }
  }
  const history = candidates.filter(
    (f) =>
      strength(f) === best ||
      (best > 0 && strength(f) > 0 && overlap(f.subject, anchor.subject) >= 2),
  );
  if (anchor.namedLine) {
    const target = anchor.namedLine;
    for (const fact of history) {
      if (!fact.namedLine) continue;
      const shared = overlap(fact.namedLine, target);
      if (shared < Math.min(fact.namedLine.size, target.size)) return empty();
    }
  }
  // Payments are transactions: the last payment does not establish total spend.
  if (kind === "expense" && history.length > 1) return empty();
  if (history.some((f) => f !== anchor && !overlap(f.subject, anchor.subject))) return empty();
  if (
    /\b(?:and|plus)\b/i.test(
      prompt.split(/\b(?:give|use|format|write|enter|state|in (?:USD|EUR|CAD|GBP))\b/i)[0] ?? "",
    ) &&
    candidates.some(
      (f) => strength(f) > 0 && !history.includes(f) && !overlap(anchor.subject, f.subject),
    )
  )
    return empty();
  const original = /\b(original(?:ly)?|initial(?:ly)?|first)\b/i.test(prompt) && !delta;
  let total: number | null = null;
  let first: Fact | undefined;
  let refs: string[] = [];
  let currency: string | null = null;
  let last: Fact | undefined;
  for (const [index, fact] of history.entries()) {
    const next = history[index + 1];
    if (
      next &&
      sameTimelineInstant(next.source.recordedAt, fact.source.recordedAt) &&
      (next.value !== fact.value ||
        next.currency !== fact.currency ||
        next.denied !== fact.denied ||
        next.change !== fact.change)
    )
      return empty();
    if (fact.change) {
      if (currency !== fact.currency || total === null || fact.value === null) return empty();
      total += fact.change * fact.value;
      refs.push(fact.source.id);
    } else {
      total = fact.value;
      refs = [fact.source.id];
      currency = fact.currency;
    }
    first ??= fact;
    last = fact;
    if (original) break;
  }
  if (!last || !first) return empty();
  if (code && currency && code !== currency) return empty();
  // An actor restriction must match the grammatical subject of a completed approval.
  // A name in a request, reported speech, or a recipient phrase is insufficient.
  const verb = "(?:approv(?:e|ed)|sign(?:ed)?(?: off)?|authori[sz](?:e|ed)|clear(?:ed)?)";
  const actor =
    prompt.match(
      new RegExp(
        `\\b(?:did|had|has) (?:the )?([a-z]+(?: [a-z]+){0,4}?) (?:actually )?${verb}\\b`,
        "i",
      ),
    )?.[1] ??
    prompt.match(
      new RegExp(
        `\\b${verb} by (?:the )?([a-z]+(?: [a-z]+){0,3}?)\\b(?= for| on| in| by|[.?,]|$)`,
        "i",
      ),
    )?.[1] ??
    prompt.match(
      new RegExp(
        `\\b(?:amount|limit|budget|money) did (?:the )?([a-z]+(?: [a-z]+){0,3}?) (?:actually )?${verb}\\b`,
        "i",
      ),
    )?.[1];
  if (actor) {
    const approvalBy = new RegExp(
      `^(?:the )?${actor}(?: team| department)? (?:has |had |actually )*(?:approved|signed|authorized|authorised|cleared)\\b`,
      "i",
    );
    let supported = false;
    for (let index = history.indexOf(last); index >= 0; index--) {
      const candidate = history[index];
      if (
        !candidate ||
        candidate.value !== last.value ||
        candidate.currency !== last.currency ||
        candidate.denied ||
        candidate.change
      )
        break;
      let statement = candidate.clause.trim();
      const owner = statement.match(/^([A-Z][\w-]*(?: [A-Z][\w-]*){0,5})'s /);
      if (
        owner?.[1] &&
        words(owner[1]).size > 0 &&
        overlap(q, words(owner[1])) === words(owner[1]).size
      )
        statement = statement.slice(owner[0].length);
      if (approvalBy.test(statement)) {
        supported = true;
        refs = [candidate.source.id];
        break;
      }
      // Only a restatement of the identical amount can inherit attribution.
      if (!/\b(still|unchanged|remains|remained|reconfirmed)\b/i.test(statement)) break;
    }
    if (!supported) return empty();
  }
  if (yesNo) {
    const asked = findAmounts(prompt.replace(/\bCAD\b|Canadian dollars?/gi, "USD")).filter(
      (a) => a.currency,
    );
    if (/\d/.test(prompt.split(/\b(?:as of|by|on)\b/i)[0] ?? "") && !asked.length) return empty();
    if (last.denied && findAmounts(last.clause).some((a) => a.currency)) return empty();
    if (asked.length) {
      const amount = asked[0];
      if (
        asked.length !== 1 ||
        !amount ||
        amount.ambiguous ||
        total === null ||
        last.denied ||
        amount.value !== total
      )
        return empty();
    }
    return last.denied || total !== null
      ? { answer: last.denied ? "No" : "Yes", citations: refs }
      : empty();
  }
  if (total === null || !currency) return empty();
  if (/\b(original|first)\b.*\b(and|as well as)\b.*\b(current|latest|revised)\b/i.test(prompt))
    return empty();
  const topUp =
    /\btop[- ]?up\b/i.test(prompt) &&
    !/\b(?:after|including|with|plus) (?:the |a )?top[- ]?up\b/i.test(prompt);
  if (topUp) {
    if (last.change !== 1 || last.value === null) return empty();
    total = last.value;
    refs = [last.source.id];
  }
  if (delta && !topUp) {
    if (first === last || first.value === null || first.currency !== currency) return empty();
    const difference = total - first.value;
    if (
      (difference <= 0 && /\b(increase|higher|raise)\b/i.test(prompt)) ||
      (difference >= 0 && /\b(decrease|lower|cut|drop)\b/i.test(prompt))
    )
      return empty();
    total = Math.abs(difference);
    refs.unshift(first.source.id);
  }
  if (unused) {
    const spending = facts.filter(
      (f) => f.kind === "expense" && f.currency === currency && strength(f) > 0,
    );
    if (spending.length !== 1 || spending[0]?.value == null) return empty();
    const payment = spending[0];
    const sameNamedLine =
      last.namedLine &&
      payment.namedLine &&
      last.namedLine.size === payment.namedLine.size &&
      overlap(last.namedLine, payment.namedLine) === last.namedLine.size;
    const explicitlyDrawnFrom =
      payment.source.id === last.source.id &&
      /\bout of (?:the |its |that )?/i.test(payment.source.text);
    if (!sameNamedLine && !explicitlyDrawnFrom) return empty();
    total -= spending[0].value;
    refs.push(spending[0].source.id);
  }
  if (/\b(combined|sum|altogether|across)\b/i.test(prompt)) return empty();
  const suffix =
    !code ||
    /\b(?:digits|number|amount|dollars)\s+(?:then|followed by|before)\s+(?:the )?(?:currency|code|USD|CAD|GBP|EUR)/i.test(
      prompt,
    );
  return {
    answer: suffix ? `${total} ${currency}` : `${currency} ${total}`,
    citations: [...new Set(refs)],
  };
}
