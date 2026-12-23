// No card for what the CRM already holds (ADR-0071). "Erin Vale, their facilities manager, says…"
// makes a model draft a contact card for Erin Vale, facilities manager, which the CRM has. Telling
// the model not to didn't stop it, so the card is dropped here, in code, for every model: before the
// turn's other cards are linked, since a contact card beside a note adds its own company to what the
// note could be about.
//
// It runs in the browser, on the model's answer, before that answer goes to the edge, because only
// the browser is told what the CRM holds (./held.ts). In doubt, the card stays.
import { type RiskFlagV2, TARGET_FIELD, type TargetV2 } from "@earshot/core";
import { nameTokens, normalizeName } from "@earshot/understanding/names";
import { fingerprint, HELD_FIELDS, type HeldContacts } from "./held";
import type { ToolProposal } from "./schema";
import { draftMention, type ProposalDraft, type UnderstandContext, understand } from "./understand";

export interface KnownContactsContext extends Omit<UnderstandContext, "turnMentions"> {
  readonly held: HeldContacts;
  /** The session's cards so far, whatever became of them. */
  readonly earlier: readonly { readonly type: string; readonly target: TargetV2 }[];
}

/** The drafts, less each contact card that only repeats what the CRM holds on a known person. */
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
  for (const [index, draft] of drafts.entries()) {
    if (draft.type === "contact") {
      const turnMentions = mentions.flatMap((mention, other) =>
        mention !== null && other !== index ? [mention] : [],
      );
      const card = understand(draft, { ...ctx, turnMentions });
      const id = card?.target.entityId ?? null;
      if (card && id !== null && !changing.has(id) && (await repeats(card, ctx))) continue;
    }
    kept.push(draft);
  }
  return kept;
}

/** Words heard faintly, but for the name: here they turned out to be just what the CRM says. */
const faint = ({ kind, field }: RiskFlagV2) =>
  kind === "low_confidence" && field !== undefined && field !== "name";
const uncertainLink = ({ kind, field }: RiskFlagV2) =>
  kind === "link_uncertain" && field === TARGET_FIELD;

/**
 * Whether a card is surely about a person the CRM holds, and every field on it is what the CRM holds
 * on them. Any other doubt raised about the card is a reason to show it.
 */
async function repeats(card: ProposalDraft, ctx: KnownContactsContext): Promise<boolean> {
  const { target, riskFlags, fields } = card;
  const id = target.decision === "linked" ? target.entityId : null;
  const record = id === null ? undefined : ctx.session.index.byId.get(id)?.entity;
  if (id === null || record?.kind !== "contact" || !Object.hasOwn(ctx.held.contacts, id)) {
    return false;
  }
  if (!riskFlags.every((item) => faint(item) || uncertainLink(item))) return false;

  const values = new Map(Object.entries(fields).map(([name, { value }]) => [name, String(value)]));
  const name = nameTokens(values.get("name") ?? "");
  const forms = [record.name, ...record.aliases].map((form) => nameTokens(form));
  // Said in part ("Erin"), it's still that name. Spelled another way, it may be a correction.
  if (!forms.some((form) => name.every((word) => form.includes(word)))) return false;
  const company = values.get("company");
  if (company !== undefined) {
    const named = ctx.session.index.byForm.get(normalizeName(company)) ?? [];
    if (!named.some(({ entity }) => entity.id === record.parentId)) return false;
  }
  const said = [...values].filter(([field]) => field !== "name" && field !== "company");
  for (const [field, value] of said) if (!(await holds(ctx, id, field, value))) return false;

  if (!riskFlags.some(uncertainLink)) return true;
  // Names that sound alike: "Katherine Moore" and "Catherine Moore". The name said in full, with a
  // title, email, or phone that's this person's and none of the others', says which.
  if (!forms.some((form) => form.join(" ") === name.join(" "))) return false;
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
