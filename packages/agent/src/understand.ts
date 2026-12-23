// The understanding step (Phase 4 spec §4.3, WP8 step 3; ADR-0027): turns the proposals the model
// drafted into `proposal.created` v2 payloads, less their ids. Pure, run in SessionDO after the
// turn's one extraction call, in four steps:
//
// 1. Evidence: every quote (each field's, the target's, and its company's) is found in the turn's
//    biased utterances (`locateQuote`) and becomes evidence (`evidenceFor`).
// 2. Link: the words that named the record go to the entity linker, with the session's index, the
//    open account, earlier links, and the companies said in the turn (`link`, ADR-0028).
// 3. Normalize and 4. check: each field's value against its quote (`checkField`, ADR-0030): dates,
//    times, and amounts read deterministically, negations, self-corrections, and support. A
//    unique reading replaces a value that disagrees with it, which `norm.llmValue` keeps.
//
// Spec §4.3's rules:
// - An unquoted target, whose words aren't in the transcript, is "none", flagged `unsupported` on
//   the target. It's never linked.
// - No target from the model (ADR-0060). It often leaves one empty when the rep did name a record,
//   so the words decide, in this order:
//   1. The name the card itself carries: a commitment's counterpart, a meeting's attendees. The
//      linker reads it like any named target, so "Alan Foster" asks which Foster, or links the
//      open account's own. It wins over the open account.
//   2. A record named elsewhere in the turn, when exactly one fits. The link is an inference, so
//      it's always marked `link_uncertain`, and "accept all" and policies leave the card alone.
//      When several fit, or the name belongs to another account than the open one, it asks.
//   3. The open account: basis "focus", flagged `implied_target`. A deal update can't target a
//      company, so it takes the open account's only deal; with no deal or several, no target.
// - A target whose quote says more than a name (ADR-0070), "Acme in Denver wants more", is read by
//   the names inside it, as in 2: marked, and a question when they name two records.
// - A deal named by its company with more words around it, "the Sparrow close date", is that
//   company's deal (ADR-0070): marked, or a question between its own deals. A company with no deal
//   takes the card itself, unless it's a deal update, which then has no record.
// - A name the session holds as one kind of record is that kind, whatever the model called it.
// - A contact proposal links on its `name` field, with its `company` field as context.
// - A deal named only by its company resolves to that company's only deal (the linker's
//   "context" basis); with several deals, the linker asks.
//
// A deal stage said in the turn that no deal update carries becomes a question of its own
// (`withSpokenStage`, ADR-0063), after the model's answer and whatever it was. Before it, a card whose own
// words say it's another kind is put right (`settleKinds`, ADR-0067).
//
// `unsupported` means one thing everywhere (ADR-0027): the words the model cited don't support
// what it wrote. A field whose quote isn't in the turn is dropped, and the flag names it; a date,
// time, or amount whose quote holds no such value keeps its value, flagged; a target whose quote
// isn't in the turn links nothing.
//
// Flags the Phase 3 patterns raised (`risk.ts`) are gone but two: `negation` now comes from the
// NegEx-style check, and `low_confidence` stays. `date` and `number`, raised on every date and
// number, gave way to the normalizers' checks of the value itself (ADR-0030).
import {
  type EntityKind,
  type ProposalCreatedV2,
  type ProposalFieldV2,
  type ProposalTypeV2,
  type RiskFlagV2,
  TARGET_FIELD,
  type TargetV2,
  type UtteranceFinalV2,
} from "@earshot/core";
import {
  carryingSpans,
  checkField,
  contentWords,
  emailAddress,
  type FieldCheck,
  type FieldInput,
  fieldKind,
} from "@earshot/understanding/faithfulness";
import {
  isLinkUncertain,
  LINKER_PARAMS_V1,
  type LinkContext,
  type LinkerParams,
  type LinkIndex,
  type LinkResult,
  link,
  type MentionInput,
} from "@earshot/understanding/link";
import { foldName, normalizeName } from "@earshot/understanding/names";
import { DEAL_STAGE_LABELS, type SpokenStage, spokenStages } from "@earshot/understanding/stages";
import { evidenceFor, locateQuote, type QuoteLocation, spanText } from "./evidence";
import { settleKinds } from "./kinds";
import { linkedMention, linkerMention, TARGET_KINDS, withRecentLinks } from "./link-context";
import {
  companiesInside,
  companiesSaid,
  kindsNamed,
  type NameSaid,
  namesInside,
  namesSaid,
  within,
} from "./names-said";
import { type ToolField, type ToolProposal, toolTarget } from "./schema";

export { linkerMention, MAX_RECENT_LINKS, withRecentLinks } from "./link-context";

/** A `proposal.created` v2 payload without its `proposalId`, which `SessionDO` mints. */
export type ProposalDraft = Omit<ProposalCreatedV2, "proposalId">;

/**
 * Evidence below this confidence gets `low_confidence` (target). With word timings it's the lowest
 * confidence among the words that carry the value (`carryingSpans`), so one shaky word there is
 * enough, and one beside them isn't.
 */
export const LOW_CONFIDENCE_THRESHOLD = 0.7;

/** The session as the linker sees it: what `start` and earlier turns established. */
export interface LinkSession {
  /** The session's records, indexed once (`buildLinkIndex`), and again after the object wakes. */
  readonly index: LinkIndex;
  /** The account open in Earshot (`start.focusEntityId`), or null. */
  readonly focusEntityId: string | null;
  /** Records linked earlier in the session, most recent first. */
  readonly recent: readonly string[];
  /** The linker's frozen parameters: `LINKER_PARAMS_V1` when absent. */
  readonly params?: LinkerParams;
}

export interface UnderstandContext {
  /** The turn's biased utterances: the only place a quote may come from. */
  readonly utterances: readonly UtteranceFinalV2[];
  readonly session: LinkSession;
  /** When the call happened (ISO 8601) and the rep's IANA time zone, for dates. */
  readonly callTime: string;
  readonly timeZone: string;
  /** The turn's other named records: their companies count as said in the turn. */
  readonly turnMentions?: readonly MentionInput[];
}

/** No target: nothing named, or nothing the words could link. */
const NO_TARGET: TargetV2 = {
  decision: "none",
  entityId: null,
  kind: null,
  basis: null,
  p: null,
  mention: null,
  company: null,
  candidates: [],
};

const flag = (kind: RiskFlagV2["kind"], field?: string): RiskFlagV2 =>
  field === undefined ? { kind } : { kind, field };

/** The value as stored: trimmed text. An empty value counts as not said, like `null`. */
function cleanValue(field: ToolField): string | number {
  return typeof field.value === "string" ? field.value.trim() : field.value;
}

/**
 * The words that named a proposal's record, as the linker takes them: from its target, or for a
 * contact from its `name` field and `company` field. Null when nothing was named or found.
 */
export function draftMention(
  draft: ToolProposal,
  utterances: readonly UtteranceFinalV2[],
): MentionInput | null {
  const located = (quote: string | undefined) =>
    quote === undefined ? null : locateQuote(quote, utterances);
  if (draft.type === "contact") {
    const name = located(draft.fields.name.quote);
    if (name === null) return null;
    const company = located(draft.fields.company?.quote);
    return {
      text: spanText(name),
      kind: "contact",
      companyText: company ? spanText(company) : null,
    };
  }
  const target = toolTarget(draft);
  if (target === null) return null;
  const mention = located(target.quote);
  if (mention === null) return null;
  const company = located(target.company?.quote);
  // As the linker reads it, but with the company said beside a deal kept: it was said in the turn.
  const companyText = company ? spanText(company) : null;
  return { ...linkerMention(spanText(mention), target.kind, companyText), companyText };
}

/**
 * Understands one drafted proposal (spec §4.3): its fields' evidence and checks, and its target.
 * Returns null for a proposal left with no supported field, as Phase 3 did.
 */
export function understand(draft: ToolProposal, ctx: UnderstandContext): ProposalDraft | null {
  const { utterances } = ctx;
  const turnText = utterances.map((utterance) => utterance.text).join("\n");

  // 1. Evidence for every field, in the draft's order.
  const located: { name: string; value: string | number; location: QuoteLocation }[] = [];
  const unsupported: RiskFlagV2[] = [];
  for (const [name, field] of Object.entries(draft.fields) as [string, ToolField | null][]) {
    if (field === null) continue;
    const value = cleanValue(field);
    if (value === "") {
      if (field.quote.trim() !== "") unsupported.push(flag("unsupported", name));
      continue;
    }
    const address = name === "email" ? emailAddress(String(value)) : null;
    const location = locateQuote(field.quote, utterances);
    // Something that isn't an email address is asked for (`contact_email`), never offered as one.
    if (location === null || (name === "email" && address === null)) {
      unsupported.push(flag("unsupported", name));
      continue;
    }
    located.push({ name, value: address ?? value, location });
  }
  if (located.length === 0) return null;

  // 3 and 4. Each value against its quote. A meeting's time reads its date, so the date goes first.
  const checks = new Map<string, FieldCheck>();
  const said = { turnText, callTime: ctx.callTime, timeZone: ctx.timeZone };
  const inputOf = (entry: (typeof located)[number]): FieldInput => ({
    field: entry.name,
    kind: fieldKind(draft.type, entry.name),
    value: entry.value,
    utterance: entry.location.utterance.text,
    span: entry.location.span,
  });
  const check = (entry: (typeof located)[number], date: string | null) => {
    const result = checkField(inputOf(entry), { ...said, date });
    checks.set(entry.name, result);
    return result;
  };
  const dateEntry = located.find((entry) => entry.name === "date");
  const dateValue = dateEntry ? check(dateEntry, null).value : null;
  const fields: Record<string, ProposalFieldV2> = {};
  const fieldFlags: RiskFlagV2[] = [];
  for (const entry of located) {
    const result =
      checks.get(entry.name) ??
      check(entry, typeof dateValue === "string" && entry.name === "time" ? dateValue : null);
    const evidence = evidenceFor(entry.location, carryingSpans(inputOf(entry), result.value, said));
    fields[entry.name] = {
      value: result.value,
      evidence,
      ...(result.norm ? { norm: result.norm } : {}),
    };
    fieldFlags.push(...result.flags.map((item) => flag(item.kind, item.field)));
    if (evidence.confidence < LOW_CONFIDENCE_THRESHOLD) {
      fieldFlags.push(flag("low_confidence", entry.name));
    }
  }

  // 2. The target.
  const { target, flags: targetFlags } = resolveTarget(draft, ctx);
  return {
    type: draft.type,
    target,
    fields,
    riskFlags: [...fieldFlags, ...unsupported, ...targetFlags],
    supersedes: null,
    linker: (ctx.session.params ?? LINKER_PARAMS_V1).version,
  };
}

/** The linker's context for a mention among the kinds `kinds`. */
function linkContext(ctx: UnderstandContext, kinds: LinkContext["kinds"]): LinkContext {
  const { session } = ctx;
  return {
    index: session.index,
    focusEntityId: session.focusEntityId,
    recent: session.recent,
    turnMentions: ctx.turnMentions ?? [],
    params: session.params ?? LINKER_PARAMS_V1,
    ...(kinds === undefined ? {} : { kinds }),
  };
}

function resolveTarget(
  draft: ToolProposal,
  ctx: UnderstandContext,
): { target: TargetV2; flags: RiskFlagV2[] } {
  if (draft.type === "contact") {
    const name = locateQuote(draft.fields.name.quote, ctx.utterances);
    // No name in the transcript: the field was dropped as unsupported, and nothing is linked.
    if (name === null) return { target: NO_TARGET, flags: [] };
    const company = draft.fields.company
      ? locateQuote(draft.fields.company.quote, ctx.utterances)
      : null;
    return linkedTarget(draft.type, name, "contact", company, ctx);
  }
  const drafted = toolTarget(draft);
  if (drafted === null) return unnamedTarget(draft, ctx);
  const mention = locateQuote(drafted.quote, ctx.utterances);
  if (mention === null) {
    // Spec §4.3: an unquoted target is never linked.
    return {
      target: { ...NO_TARGET, kind: drafted.kind },
      flags: [flag("unsupported", TARGET_FIELD)],
    };
  }
  const kind = targetKind(draft, drafted.kind);
  const inside = namesInside(mention, kind, ctx.session.index);
  if (inside.length > 0) {
    const context = { ...ctx, turnMentions: turnMentionsFor(draft, ctx) };
    const found = inferredTarget(
      draft.type,
      inside,
      impliedTarget(draft.type, ctx.session),
      context,
    );
    if (found !== null) return companyOfNote(draft, mention, found, ctx) ?? found;
  }
  const company = drafted.company ? locateQuote(drafted.company.quote, ctx.utterances) : null;
  const linked = linkedTarget(draft.type, mention, kind, company, ctx);
  const read = (kind === "deal" ? dealOfCompany(draft.type, mention, linked, ctx) : null) ?? linked;
  return companyOfNote(draft, mention, read, ctx) ?? read;
}

/** Words for a deal, whatever its name in the CRM. */
const SAYS_DEAL = /\b(?:deals?|renewals?|pilots?|opportunity|opportunities)\b/iu;

/**
 * The company a note names, where the linker asks between it and its own deals (ADR-0075): a note
 * that names a company and no deal is about the company. Null to keep the question: another company
 * may be meant, or something said in the turn points to a deal.
 */
function companyOfNote(
  draft: ToolProposal,
  quote: QuoteLocation,
  asked: Resolved,
  ctx: UnderstandContext,
): Resolved | null {
  if (draft.type !== "note" || asked.target.decision !== "ask") return null;
  const { index } = ctx.session;
  const [name, ...others] = companiesInside(quote, index);
  if (name === undefined || others.length > 0) return null;
  // Among companies alone, one that sounds like it is still a rival, and keeps the question.
  const read = linkedTarget(draft.type, name.location, "company", null, ctx, ["company"]);
  const id = read.target.entityId;
  if (id === null) return null;
  const deals = (index.children.get(id) ?? []).filter(({ entity }) => entity.kind === "deal");
  const own = new Set([id, ...deals.map(({ entity }) => entity.id)]);
  if (recordsOf(asked.target).some((record) => !own.has(record))) return null;

  if ((ctx.turnMentions ?? []).some(({ kind }) => kind === "deal")) return null;
  const said = ctx.utterances.map(({ text }) => text).join("\n");
  if (SAYS_DEAL.test(said)) return null;
  const words = new Set(contentWords(said));
  const company = new Set(contentWords(index.byId.get(id)?.entity.name ?? ""));
  const named = deals.some(({ entity }) =>
    contentWords(entity.name).some((word) => words.has(word) && !company.has(word)),
  );
  return named ? null : read;
}

/** The kind of record a target names: a deal update is about a deal, whatever the model called it. */
function targetKind(draft: ToolProposal, kind: EntityKind): EntityKind {
  return draft.type === "deal_update" ? "deal" : kind;
}

/**
 * The record of a deal named by its company (ADR-0070), where the linker linked nothing to the whole
 * quote (`linked`): "the Atmos close date" scores badly against every name, and "Verdant pilot" best
 * against other companies' pilots. Null to keep the linker's answer.
 */
function dealOfCompany(
  type: ProposalTypeV2,
  quote: QuoteLocation,
  linked: Resolved,
  ctx: UnderstandContext,
): Resolved | null {
  // Linked to another company's deal, the name was misheard: "Acmi expansion", and only Acme has one.
  if (linked.target.decision === "linked") return null;
  const { index } = ctx.session;
  const names = companiesInside(quote, index);
  const [name] = names;
  if (name === undefined) return null;
  const companies = [
    ...new Set(
      names.flatMap(({ location }) => index.byForm.get(normalizeName(spanText(location))) ?? []),
    ),
  ].filter(({ entity }) => entity.kind === "company");
  const deals = companies.flatMap(({ entity }) =>
    (index.children.get(entity.id) ?? []).filter((record) => record.entity.kind === "deal"),
  );
  // The company's name and nothing more may mean the company or its deal: the linker weighs them.
  const bare = kindsNamed(spanText(quote), index).length > 0;
  if (bare && type !== "deal_update" && deals.length > 0) return null;
  const own = new Set([...companies, ...deals].map(({ entity }) => entity.id));
  const kind = deals.length > 0 || type === "deal_update" ? "deal" : "company";
  const read = linkedTarget(type, name.location, kind, null, ctx);
  const known = read.target.decision === "linked" ? asInferred(read) : read;
  // A company that sounds like it may have been said instead, and the words around it can help say
  // which, unless what they fit best is a deal of neither ("Peer pilot": Juniper Bay's).
  const heard = recordsOf(read.target);
  if (heard.some((id) => !own.has(id))) {
    const [best] = recordsOf(linked.target);
    return best !== undefined && (own.has(best) || heard.includes(best)) ? null : known;
  }
  if (kind === "company") return known;
  if (deals.length === 0) {
    const { mention } = read.target;
    return { target: { ...NO_TARGET, kind, mention }, flags: [] };
  }

  // The words around the name choose between its deals: "the Acme renewal date".
  const around = new Set(contentWords(spanText(quote)));
  for (const { entity } of companies) {
    for (const word of contentWords(entity.name)) around.delete(word);
  }
  const shared = deals.map(
    ({ entity }) => new Set(contentWords(entity.name).filter((word) => around.has(word))).size,
  );
  const most = Math.max(...shared);
  const likeliest = deals.filter((_, n) => shared[n] === most).map(({ entity }) => entity.id);
  const [entityId, ...others] = likeliest;
  if (entityId === undefined || others.length > 0 || companies.length > 1) {
    return askBetween(likeliest, read.target);
  }
  const odds = read.target.candidates.filter(({ entityId: id }) => id !== null && own.has(id));
  const p = odds.find((candidate) => candidate.entityId === entityId)?.p ?? 1 / deals.length;
  const rest = odds.filter((candidate) => candidate.entityId !== entityId);
  return asInferred({
    target: {
      ...read.target,
      decision: "linked",
      entityId,
      p,
      candidates: [{ entityId, p }, ...rest],
    },
    flags: [],
  });
}

/** A link the words don't make outright: its basis is the context, and it's always marked. */
function asInferred({ target, flags }: Resolved): Resolved {
  const marked = flags.some((item) => item.kind === "link_uncertain");
  return {
    target: { ...target, basis: "context" },
    flags: marked ? flags : [...flags, flag("link_uncertain", TARGET_FIELD)],
  };
}

/** The draft, its target's kind as the session holds the name: a company the model called a person. */
function asHeld(draft: ToolProposal, ctx: Pick<UnderstandContext, "utterances" | "session">) {
  if (draft.type === "contact" || draft.type === "deal_update" || !draft.target) return draft;
  const { target } = draft;
  const quote = locateQuote(target.quote, ctx.utterances);
  const [kind, ...others] = quote ? kindsNamed(spanText(quote), ctx.session.index) : [];
  if (kind === undefined || others.length > 0) return draft;
  // A deal is often named by its company (spec §4.3). A note on it is still about the company.
  if (target.kind === "deal" && draft.type !== "note") return draft;
  return { ...draft, target: { ...target, kind } };
}

/** The linker's decision on a named record, as `TargetV2`, and the flags it raises. */
function linkedTarget(
  type: ProposalTypeV2,
  mention: QuoteLocation,
  kind: MentionInput["kind"],
  company: QuoteLocation | null,
  ctx: UnderstandContext,
  kinds: readonly EntityKind[] = TARGET_KINDS[type],
): { target: TargetV2; flags: RiskFlagV2[] } {
  const text = spanText(mention);
  const companyText = company ? spanText(company) : null;
  const result: LinkResult = link(linkerMention(text, kind, companyText), linkContext(ctx, kinds));
  const target: TargetV2 = {
    decision: result.decision,
    entityId: result.entityId,
    kind,
    basis: result.basis,
    p: result.p,
    mention: { quote: text, evidence: evidenceFor(mention) },
    company:
      company && companyText !== null
        ? {
            quote: companyText,
            evidence: evidenceFor(company),
            entityId: linkCompany(companyText, ctx),
          }
        : null,
    candidates: result.candidates.map((candidate) => ({
      entityId: candidate.entityId,
      p: candidate.p,
    })),
  };
  const flags: RiskFlagV2[] = [];
  if (result.decision === "ask") flags.push(flag("ambiguous_target", TARGET_FIELD));
  if (result.decision === "new") flags.push(flag("new_entity", TARGET_FIELD));
  if (isLinkUncertain(result)) flags.push(flag("link_uncertain", TARGET_FIELD));
  return { target, flags };
}

/** The company said with a contact or deal, linked on its own: its record if linked, else null. */
function linkCompany(text: string, ctx: UnderstandContext): string | null {
  const result = link({ text, kind: "company" }, linkContext(ctx, ["company"]));
  return result.decision === "linked" ? result.entityId : null;
}

type Resolved = { target: TargetV2; flags: RiskFlagV2[] };

/** A record in a question must be at least this likely: the tray's `ASK_MIN_P`. */
const ASK_MIN_P = 0.05;
/** The most records a question offers. */
const MAX_ASKED = 3;

/** Whether a draft's target names its record outright, not by a sentence that holds the name. */
function namesItsRecord(
  draft: ToolProposal,
  ctx: Pick<UnderstandContext, "utterances" | "session">,
): boolean {
  if (draft.type === "contact") return true;
  const target = toolTarget(draft);
  if (target === null) return false;
  const quote = locateQuote(target.quote, ctx.utterances);
  const kind = targetKind(draft, target.kind);
  return quote === null || namesInside(quote, kind, ctx.session.index).length === 0;
}

/** The turn's other named records, and for a draft that names none outright every company said. */
function turnMentionsFor(
  draft: ToolProposal,
  ctx: Pick<UnderstandContext, "utterances" | "session" | "turnMentions">,
): readonly MentionInput[] {
  const others = ctx.turnMentions ?? [];
  if (namesItsRecord(draft, ctx)) return others;
  const said = namesSaid(ctx.utterances, ctx.session.index, others);
  const known = new Set(others.map((mention) => mention.text));
  return [...others, ...companiesSaid(said).filter((mention) => !known.has(mention.text))];
}

/** The quote of the name a card carries besides its target: who a promise or a meeting is with. */
function carriedName(draft: ToolProposal): string | undefined {
  if (draft.type === "commitment") return draft.fields.counterpart?.quote;
  if (draft.type === "meeting") return draft.fields.attendees?.quote;
  return undefined;
}

/** A target that names a record, or asks between likely ones; not a new record, or no record. */
function fits({ target }: Resolved): boolean {
  if (target.decision === "linked") return true;
  return target.decision === "ask" && target.candidates.some(isLikely);
}

function isLikely(candidate: TargetV2["candidates"][number]): boolean {
  return candidate.entityId !== null && candidate.p >= ASK_MIN_P;
}

/** The records a target links or asks about. */
function recordsOf(target: TargetV2): string[] {
  if (target.entityId !== null) return [target.entityId];
  return target.candidates.filter(isLikely).flatMap(({ entityId }) => entityId ?? []);
}

/** The model named no record: the words do, or the open account is implied (see the header). */
function unnamedTarget(draft: ToolProposal, context: UnderstandContext): Resolved {
  const ctx = { ...context, turnMentions: turnMentionsFor(draft, context) };
  const said = namesSaid(ctx.utterances, ctx.session.index, context.turnMentions);
  const implied = impliedTarget(draft.type, ctx.session);

  const quote = carriedName(draft);
  const carried = quote === undefined ? null : locateQuote(quote, ctx.utterances);
  if (carried !== null) {
    const inside = said.filter((name) => within(name, carried));
    const named = pickNamed(draft.type, inside, implied, ctx) ?? heardAs(carried, draft, ctx);
    if (named !== null) return named;
  }

  const named = inferredTarget(draft.type, said, implied, ctx);
  // The open account, named elsewhere in the turn, is still only implied by this card.
  return named === null || isImplied(named.target, implied) ? implied : named;
}

/** Whether a target is the record the open account implies anyway. */
function isImplied(target: TargetV2, implied: Resolved): boolean {
  return target.entityId !== null && target.entityId === implied.target.entityId;
}

/** The record these names give a card that names none outright: marked, or asked; null for none. */
function inferredTarget(
  type: ProposalTypeV2,
  said: readonly NameSaid[],
  implied: Resolved,
  ctx: UnderstandContext,
): Resolved | null {
  const named = pickNamed(type, said, implied, ctx);
  if (named === null) return null;
  const { focusEntityId, index } = ctx.session;
  const outside = recordsOf(named.target).filter(
    (id) => id !== focusEntityId && index.byId.get(id)?.entity.parentId !== focusEntityId,
  );
  if (outside.length > 0 && implied.target.entityId !== null) {
    // Another account's record was named while this one is open: either may be meant.
    return askBetween([...recordsOf(named.target), implied.target.entityId], named.target);
  }
  // "Acme Corp", said with Acme Corp open, may be the company or its deal: it's still the account.
  if (named.target.decision === "ask" && implied.target.entityId !== null) return implied;
  if (named.target.decision !== "linked" || named.target.basis === "focus") return named;
  // The words and the open account agree, so there's nothing to doubt.
  if (isImplied(named.target, implied)) return named;
  return asInferred(named);
}

/** A carried name the CRM doesn't hold word for word, as the person or company it sounds like. */
function heardAs(
  quote: QuoteLocation,
  draft: ToolProposal,
  ctx: UnderstandContext,
): Resolved | null {
  const read = (["contact", "company"] as const)
    .map((kind) => linkedTarget(draft.type, quote, kind, null, ctx))
    .filter(fits);
  const linked = read.filter(({ target }) => target.decision === "linked");
  const best = (linked.length > 0 ? linked : read).sort(
    (a, b) => (b.target.p ?? 0) - (a.target.p ?? 0),
  );
  return best[0] ?? null;
}

/** The one record among the names that fits the proposal, or a question; null when none fits. */
function pickNamed(
  type: ProposalTypeV2,
  names: readonly NameSaid[],
  implied: Resolved,
  ctx: UnderstandContext,
): Resolved | null {
  const { focusEntityId, index } = ctx.session;
  const parentOf = (id: string) => index.byId.get(id)?.entity.parentId;
  const found: Resolved[] = [];
  for (const name of names) {
    const result = linkedName(type, name, ctx);
    if (result === null) continue;
    // A name the CRM doesn't hold, between people it only sounds like, is its own card's question.
    // It's no reason to doubt the open account on this one.
    const held = index.byForm.has(normalizeName(spanText(name.location)));
    if (result.target.decision === "ask" && !held && implied.target.entityId !== null) continue;
    const records = recordsOf(result.target).join();
    if (!found.some(({ target }) => recordsOf(target).join() === records)) found.push(result);
  }
  // "Coastal Power Systems. Allen Foster, their CEO": the company says which Foster it is.
  const specific = found.filter(
    ({ target }) =>
      target.entityId === null ||
      !found.some(
        (other) => other.target.entityId && parentOf(other.target.entityId) === target.entityId,
      ),
  );
  const [only, ...rest] = specific;
  if (only === undefined) return null;
  if (rest.length === 0) return only;
  const records = [...new Set(found.flatMap(({ target }) => recordsOf(target)))];
  // Two people from the open account are the account's.
  const oneAccount = records.every((id) => id === focusEntityId || parentOf(id) === focusEntityId);
  if (focusEntityId !== null && oneAccount && implied.target.entityId !== null) return implied;
  return askBetween(records, only.target);
}

/** A name as the record it links to, or a question when it's the name of two kinds of record. */
function linkedName(type: ProposalTypeV2, name: NameSaid, ctx: UnderstandContext): Resolved | null {
  const read = name.kinds.flatMap((said) => {
    // A deal is often named by its company (spec §4.3). A person names no deal.
    const kind = TARGET_KINDS[type].includes(said) ? said : said === "company" ? "deal" : null;
    const result = kind === null ? null : linkedTarget(type, name.location, kind, null, ctx);
    return result !== null && fits(result) ? [result] : [];
  });
  const [first] = read;
  if (first === undefined) return null;
  const records = [...new Set(read.flatMap(({ target }) => recordsOf(target)))];
  return read.length > 1 && records.length > 1 ? askBetween(records, first.target) : first;
}

/** A question between records nothing separates, on the words that named the first. */
function askBetween(records: readonly string[], named: TargetV2): Resolved {
  const distinct = [...new Set(records)];
  const p = 1 / distinct.length;
  // The last is the open account when there is one, so it keeps its place.
  const last = distinct.at(-1);
  const asked =
    distinct.length <= MAX_ASKED || last === undefined
      ? distinct
      : [...distinct.slice(0, MAX_ASKED - 1), last];
  return {
    target: {
      ...named,
      decision: "ask",
      entityId: null,
      basis: null,
      p,
      candidates: asked.map((entityId) => ({ entityId, p })),
    },
    flags: [flag("ambiguous_target", TARGET_FIELD)],
  };
}

/**
 * No record named (spec §4.3): the open account, if the proposal type can target it, or for a
 * deal update the open account's only deal. Otherwise no target.
 */
function impliedTarget(
  type: ProposalTypeV2,
  session: LinkSession,
): { target: TargetV2; flags: RiskFlagV2[] } {
  const { focusEntityId, index } = session;
  const account = focusEntityId === null ? undefined : index.byId.get(focusEntityId)?.entity;
  if (!account) return { target: NO_TARGET, flags: [] };
  const kinds = TARGET_KINDS[type];
  let entityId: string | null = kinds.includes(account.kind) ? account.id : null;
  if (entityId === null && kinds.includes("deal")) {
    const deals = (index.children.get(account.id) ?? []).filter(
      (record) => record.entity.kind === "deal",
    );
    if (deals.length === 1) entityId = deals[0]?.entity.id ?? null;
  }
  if (entityId === null) return { target: NO_TARGET, flags: [] };
  return {
    target: { ...NO_TARGET, decision: "linked", entityId, basis: "focus" },
    flags: [flag("implied_target", TARGET_FIELD)],
  };
}

/**
 * What a proposal's target linker read: the mention as it read it (null when nothing was named),
 * the kinds allowed, the earlier links the proposal saw, and the turn's other named records. The
 * second witness is compared with the same context (WP9, `witnessTurn`).
 */
export interface LinkDraft {
  readonly mention: MentionInput | null;
  readonly kinds: readonly EntityKind[];
  readonly recent: readonly string[];
  readonly turnMentions: readonly MentionInput[];
}

export interface TurnUnderstanding {
  /**
   * The turn's proposals, in the order the model drafted them, without the ones dropped, and then
   * the question about a stage it left out, if any.
   */
  readonly proposals: readonly ProposalDraft[];
  /** For each proposal, in the same order: what its target's linker read. */
  readonly links: readonly LinkDraft[];
  /** The session's earlier links once this turn's are added (`withRecentLinks`). */
  readonly recent: readonly string[];
}

/** A turn's drafts once its spoken stages are looked at, and the stage question among them. */
interface StagedDrafts {
  readonly drafts: readonly ToolProposal[];
  readonly question: { readonly draft: ToolProposal; readonly readings: string[] } | null;
}

/** The most readings a field offers: `FieldNorm`'s limit. */
const MAX_READINGS = 3;

/**
 * A stage the rep said is never lost (ADR-0063). When no deal update carries the last stage the
 * turn says, a deal update asks about it: "Move … to Closed won?". The last one, because an
 * earlier one is often history or taken back ("contract sent, no, closed won"). A note that says
 * nothing beyond the words that moved the deal goes, since the deal's card quotes them.
 */
function withSpokenStage(
  drafts: readonly ToolProposal[],
  { utterances, session }: Pick<UnderstandContext, "utterances" | "session">,
): StagedDrafts {
  const spoken = spokenStages(utterances.map((utterance) => utterance.text).join("\n"));
  const last = spoken.at(-1);
  if (last === undefined) return { drafts, question: null };
  const kept = drafts.filter((draft) => !repeats(draft, spoken));
  const open = spoken
    .map(({ stage }) => stage)
    .filter((stage) => !drafts.some((draft) => carriesStage(draft, stage, utterances)));
  if (!open.includes(last.stage)) return { drafts: kept, question: null };
  const quote = locateQuote(last.said, utterances) ? last.said : last.sentence;
  const draft: ToolProposal = {
    type: "deal_update",
    target: stageTarget(quote, drafts, utterances, session.index),
    fields: { stage: { value: last.stage, quote }, amount: null, closeDate: null },
  };
  const readings = [...new Set(open.reverse())].slice(0, MAX_READINGS);
  return { drafts: [...kept, draft], question: { draft, readings } };
}

/** Whether a deal update proposes a stage, with a quote that's in the turn. */
function carriesStage(
  draft: ToolProposal,
  stage: string,
  utterances: readonly UtteranceFinalV2[],
): boolean {
  const field = draft.type === "deal_update" ? draft.fields.stage : null;
  if (field === null || locateQuote(field.quote, utterances) === null) return false;
  const value = foldName(String(field.value));
  if (value === "") return false;
  const listed = DEAL_STAGE_LABELS.some((label) => foldName(label) === value);
  // "Won", from "closed won": the model's own word for the stage it quotes.
  return listed ? value === foldName(stage) : foldName(field.quote).includes(foldName(stage));
}

/**
 * The record a spoken stage is about: the one named in the words that say it, by the model for
 * another proposal or as the CRM holds it. Null when they name none or several, so the rest of
 * the turn decides, as for any card without a target; another deal's update never lends its own.
 */
function stageTarget(
  quote: string,
  drafts: readonly ToolProposal[],
  utterances: readonly UtteranceFinalV2[],
  index: LinkIndex,
): Extract<ToolProposal, { type: "deal_update" }>["target"] {
  const words = locateQuote(quote, utterances);
  if (words === null) return null;
  const targets = drafts.flatMap((draft) => {
    const target = toolTarget(draft);
    return target !== null && target.kind !== "contact" ? [target] : [];
  });
  const quoted = targets.map(({ quote: text, kind }) => ({ text, kind, companyText: null }));
  const named = namesSaid(utterances, index, quoted).filter(
    (name) => within(name, words) && name.kinds.some((kind) => kind !== "contact"),
  );
  const [only, ...others] = named;
  if (only === undefined || others.length > 0) return null;
  const text = spanText(only.location);
  const company = targets.find((target) => target.quote === text)?.company ?? null;
  // A deal is often named by its company (spec §4.3), and only a deal has a stage.
  return { quote: text, kind: "deal", company };
}

/** Whether a note says a stage and nothing beyond the words that said it, and their reason. */
function repeats(note: ToolProposal, spoken: readonly SpokenStage[]): boolean {
  if (note.type !== "note") return false;
  const words = contentWords(String(note.fields.body.value));
  return spoken.some(({ stage, said }) => {
    const heard = new Set(contentWords(said));
    return (
      contentWords(stage).every((word) => words.includes(word)) &&
      words.every((word) => heard.has(word))
    );
  });
}

/** The proposal as a question about its stage: loud, so nothing accepts it without a look. */
function asStageQuestion(proposal: ProposalDraft, readings: string[]): ProposalDraft {
  const { stage } = proposal.fields;
  if (stage === undefined) return proposal;
  const asked = proposal.riskFlags.some(
    ({ kind, field }) => kind === "ambiguous_value" && field === "stage",
  );
  return {
    ...proposal,
    fields: { ...proposal.fields, stage: { ...stage, norm: { ...stage.norm, readings } } },
    riskFlags: asked
      ? proposal.riskFlags
      : [flag("ambiguous_value", "stage"), ...proposal.riskFlags],
  };
}

/**
 * Understands a turn's drafts in order, once their kinds are settled, with a question for a stage nobody proposed. Each proposal sees the others' named records as said in
 * the turn, and the records the turn's earlier proposals linked as earlier links.
 */
export function understandTurn(
  modelDrafts: readonly ToolProposal[],
  ctx: Omit<UnderstandContext, "turnMentions">,
): TurnUnderstanding {
  const settled = settleKinds(modelDrafts, ctx.utterances).map((draft) => asHeld(draft, ctx));
  const { drafts, question } = withSpokenStage(settled, ctx);
  const mentions = drafts.map((draft) => draftMention(draft, ctx.utterances));
  let recent = [...ctx.session.recent];
  const proposals: ProposalDraft[] = [];
  const links: LinkDraft[] = [];
  drafts.forEach((draft, index) => {
    const turnMentions = mentions.filter(
      (mention, other): mention is MentionInput => mention !== null && other !== index,
    );
    const seen = { ...ctx, session: { ...ctx.session, recent }, turnMentions };
    const proposal = understand(draft, seen);
    if (proposal === null) return;
    proposals.push(
      question?.draft === draft ? asStageQuestion(proposal, question.readings) : proposal,
    );
    links.push({
      mention: linkedMention(proposal.target),
      kinds: TARGET_KINDS[draft.type],
      recent,
      turnMentions: turnMentionsFor(draft, seen),
    });
    recent = withRecentLinks(recent, [proposal]);
  });
  return { proposals, links, recent };
}
