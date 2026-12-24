// No card for what the CRM already holds (ADR-0071). "Erin Vale, their facilities manager, says…"
// makes a model draft a contact card for Erin Vale, facilities manager, which the CRM has. Telling
// the model not to didn't stop it, so the card is dropped here, in code, for every model: before the
// turn's other cards are linked, since a contact card beside a note adds its own company to what the
// note could be about.
//
// A title that only describes a job the CRM already names is left off first: "runs their supply
// chain" isn't a title.
//
// It runs in the browser, on the model's answer, before that answer goes to the edge, because only
// the browser is told what the CRM holds (./held.ts). In doubt, the card stays.
import { type EntityRef, type RiskFlagV2, TARGET_FIELD, type TargetV2 } from "@earshot/core";
import { foldName, normalizeName } from "@earshot/understanding/names";
import { withNamesAlone } from "./contact-quotes";
import { locateQuote, spanText } from "./evidence";
import { fingerprint, HELD_FIELDS, type HeldContacts } from "./held";
import { companiesInside, companiesSaid, kindsNamed, namesSaid } from "./names-said";
import type { ToolProposal } from "./schema";
import { draftMention, type ProposalDraft, type UnderstandContext, understand } from "./understand";

type ContactDraft = Extract<ToolProposal, { type: "contact" }>;

export interface KnownContactsContext extends Omit<UnderstandContext, "turnMentions"> {
  readonly held: HeldContacts;
  /** The session's cards so far, whatever became of them. */
  readonly earlier: readonly { readonly type: string; readonly target: TargetV2 }[];
}

/**
 * The drafts, less each contact card that only repeats what the CRM holds on a known person, and
 * less a described job on one that says something else too.
 */
export async function withoutKnownContacts(
  drafts: readonly ToolProposal[],
  ctx: KnownContactsContext,
): Promise<readonly ToolProposal[]> {
  if (!drafts.some((draft) => draft.type === "contact")) return drafts;
  // A person an earlier card changes may be put back as they were: "no, still facilities manager".
  const changing = new Set(
    ctx.earlier.flatMap(({ type, target }) => (type === "contact" ? (target.entityId ?? []) : [])),
  );
  const mentions = drafts.map((draft) => draftMention(draft, ctx.utterances));
  const kept: ToolProposal[] = [];
  for (const [index, drafted] of drafts.entries()) {
    if (drafted.type !== "contact") {
      kept.push(drafted);
      continue;
    }
    const draft = withNamesAlone(drafted, ctx.utterances);
    // A company quoted with more around it still has to pass `saysCompany`.
    const loose = draft.fields.company?.quote !== drafted.fields.company?.quote;
    const turnMentions = mentions.flatMap((mention, other) =>
      mention !== null && other !== index ? [mention] : [],
    );
    const read = (contact: ContactDraft) => {
      const card = understand(contact, { ...ctx, turnMentions });
      const id = card?.target.entityId ?? null;
      return id !== null && changing.has(id) ? null : card;
    };
    const plain = withoutDescribedJob(draft, ctx);
    const plainCard = plain && read(plain);
    const titled = plainCard && hasTitle(plainCard, loose, ctx);
    const card = titled ? plainCard : read(draft);
    if (card && (await repeats(card, loose, ctx))) continue;
    kept.push(titled ? plain : draft);
  }
  return kept;
}

/**
 * What a rep says in place of a title: "runs their supply chain". Only the common verbs, and only as
 * said of one person now: no title starts with one, and a job said with any other keeps its card.
 */
const DESCRIBES_JOB =
  /^(?:who |whos |hes |shes )?(?:runs|handles|manages|leads|heads|oversees|looks after|takes care of|(?:is )?in charge of|(?:is )?responsible for) /;
/**
 * Words that make a job news: "runs their supply chain now, not procurement". Looked for in the
 * whole turn, since missing one loses a real change, while a needless one only keeps a card.
 */
const SAYS_CHANGE =
  /\b(?:now|new|newly|just|recently|not|no longer|anymore|used to|these days|instead|since|start(?:s|ed|ing)?|joined|bec[ao]mes?|took|taken|taking|takes over|mov(?:ed|ing)|promoted|switched|replac(?:ed|es|ing)|changed?|update|title)\b/;

/**
 * The card with its title left off, when the words quoted for it describe a job rather than name one:
 * accepted, "runs supply chain" would replace "Supply Chain Lead". Null when it's a title, or when
 * the turn says something changed.
 */
function withoutDescribedJob(
  draft: ContactDraft,
  { utterances }: KnownContactsContext,
): ContactDraft | null {
  const { name, title } = draft.fields;
  if (title === null) return null;
  const quoted = foldName(title.quote);
  const person = `${foldName(name.quote)} `;
  const job = quoted.startsWith(person) ? quoted.slice(person.length) : quoted;
  if (!DESCRIBES_JOB.test(`${job} `)) return null;
  if (utterances.some(({ text }) => SAYS_CHANGE.test(foldName(text)))) return null;
  return { ...draft, fields: { ...draft.fields, title: null } };
}

/** Whether a card is surely about a person the CRM holds with a title. */
function hasTitle(card: ProposalDraft, loose: boolean, ctx: KnownContactsContext): boolean {
  const id = samePerson(card, loose, ctx);
  return (
    id !== null && !card.riskFlags.some(uncertainLink) && ctx.held.contacts[id]?.title !== undefined
  );
}

/** Words heard faintly, but for the name: here they turned out to be just what the CRM says. */
const faint = ({ kind, field }: RiskFlagV2) =>
  kind === "low_confidence" && field !== undefined && field !== "name";
/** The words quoted for the company aren't its name alone: `saysCompany` reads them. */
const looseCompany = ({ kind, field }: RiskFlagV2) =>
  kind === "value_mismatch" && field === "company";
const uncertainLink = ({ kind, field }: RiskFlagV2) =>
  kind === "link_uncertain" && field === TARGET_FIELD;

/**
 * The person the CRM holds whom a card is about, by the name and company it holds, or null. Any
 * doubt raised about the card but a sound-alike's (`uncertainLink`) is a reason to say null, and so
 * is a company quoted loosely, unless the words still say it's theirs (`saysCompany`).
 */
function samePerson(card: ProposalDraft, loose: boolean, ctx: KnownContactsContext): string | null {
  const { target, riskFlags, fields } = card;
  const id = target.decision === "linked" ? target.entityId : null;
  const record = id === null ? undefined : ctx.session.index.byId.get(id)?.entity;
  if (record?.kind !== "contact" || !Object.hasOwn(ctx.held.contacts, record.id)) return null;
  const known = (item: RiskFlagV2) => faint(item) || uncertainLink(item) || looseCompany(item);
  if (!riskFlags.every(known)) return null;

  // The full name, as the CRM spells it. Another spelling may be a correction, and "Erin" may be an
  // Erin the session wasn't sent: it holds at most 250 of the CRM's records.
  const name = normalizeName(String(fields.name?.value ?? ""));
  if (![record.name, ...record.aliases].some((form) => normalizeName(form) === name)) return null;
  if (fields.company) {
    const named = ctx.session.index.byForm.get(normalizeName(String(fields.company.value))) ?? [];
    if (!named.some(({ entity }) => entity.id === record.parentId)) return null;
    if ((loose || riskFlags.some(looseCompany)) && !saysCompany(card, record, ctx)) return null;
  }
  return record.id;
}

/** Words that make a company a person's old one: "left Blue Harbor for a startup". */
const SAYS_LEFT =
  /\b(?:left|leaves?|leaving|former|formerly|previously|ex|quit|went|joins|joining|hired)\b/;
/** Somewhere else a person may be, once the names the session holds are taken out: "at Quillmark". */
const ELSEWHERE = /\b(?:at|to|for|with|from|by|join(?:s|ed|ing)?)\s+\p{Lu}/u;
/** A quote that says "their" for the company named before it. */
const THEIR = /^(?:their|theirs|they|them)\b/;

/**
 * Whether the words quoted for a card's company say the one the CRM has the person at, though they
 * aren't the name on the card: its short name, "Blue Harbor in Denver, spelled…", or "Their". The
 * turn must name that company, no other the session holds, nowhere else the person may be, and no
 * change: a quote that fits badly may be a new employer.
 */
function saysCompany(
  { target }: ProposalDraft,
  person: Pick<EntityRef, "name" | "parentId">,
  { session: { index }, utterances }: KnownContactsContext,
): boolean {
  const quote = target.company && locateQuote(target.company.quote, utterances);
  if (!quote) return false;
  const turn = utterances.map(({ text }) => foldName(text));
  if (turn.some((text) => SAYS_CHANGE.test(text) || SAYS_LEFT.test(text))) return false;

  const names = companiesSaid(namesSaid(utterances, index));
  const unknown = utterances.map(({ text }) =>
    [person.name, ...names.map((name) => name.text)].reduce(
      (rest, name) => rest.replaceAll(name, ""),
      text,
    ),
  );
  if (unknown.some((text) => ELSEWHERE.test(text))) return false;
  const companies = names
    .flatMap(({ text }) => index.byForm.get(normalizeName(text)) ?? [])
    .filter(({ entity }) => entity.kind === "company");
  if (companies.length === 0) return false;
  if (companies.some(({ entity }) => entity.id !== person.parentId)) return false;

  const words = spanText(quote);
  if (kindsNamed(words, index).includes("company")) {
    const named = index.byForm.get(normalizeName(words)) ?? [];
    return named.some(({ entity }) => entity.id === person.parentId);
  }
  if (companiesInside(quote, index).length > 0) return true;
  // "Their facilities manager, Erin Vale" names nobody else: another capital may be a new employer.
  const [, ...rest] = words.replace(person.name, "").split(/\s+/);
  return THEIR.test(foldName(words)) && !rest.some((word) => /^\p{Lu}/u.test(word));
}

/** Whether a card is surely about a person the CRM holds, and says only what the CRM holds. */
async function repeats(
  card: ProposalDraft,
  loose: boolean,
  ctx: KnownContactsContext,
): Promise<boolean> {
  const { target, riskFlags, fields } = card;
  const id = samePerson(card, loose, ctx);
  if (id === null) return false;
  const values = Object.entries(fields).map(([name, { value }]) => [name, String(value)] as const);
  const said = values.filter(([field]) => field !== "name" && field !== "company");
  for (const [field, value] of said) if (!(await holds(ctx, id, field, value))) return false;

  if (!riskFlags.some(uncertainLink)) return true;
  // Names that sound alike: "Katherine Moore" and "Catherine Moore". A title, email, or phone that's
  // this person's and none of the others' says which.
  for (const { entityId } of target.candidates) {
    if (entityId === null || entityId === id) continue;
    const theirs = await Promise.all(
      said.map(([field, value]) => holds(ctx, entityId, field, value)),
    );
    if (theirs.every(Boolean)) return false;
  }
  return said.length > 0;
}

/** Whether the CRM holds `value` as contact `entityId`'s `field`. */
async function holds(
  { held }: KnownContactsContext,
  entityId: string,
  name: string,
  value: string,
): Promise<boolean> {
  const field = HELD_FIELDS.find((item) => item === name);
  const contact = Object.hasOwn(held.contacts, entityId) ? held.contacts[entityId] : undefined;
  if (field === undefined || contact?.[field] === undefined) return false;
  return (await fingerprint(held.salt, entityId, field, value)) === contact[field];
}
