// The CRM names said in a turn, for a proposal whose model named no record. The first real debrief
// had one: "I promised Alan Foster an onboarding plan" came back with an empty target and "Alan
// Foster" in the commitment's counterpart, and the card had no record. Pure.
//
// Only names the session's records hold, word for word (a name, an alias, a deal as it's said),
// count here: this reads every word of the turn, so anything looser would find names nobody said.
// The linker then settles sound-alikes, as it does for a name the model quoted.
import type { EntityKind, UtteranceFinalV2 } from "@earshot/core";
import type { LinkIndex, MentionInput } from "@earshot/understanding/link";
import { normalizeName } from "@earshot/understanding/names";
import { locateQuote, type QuoteLocation, spanText, wordSpans } from "./evidence";

/**
 * Words of the turn that name a record, and the kinds of record they may name. More than one when,
 * say, a company and a person share the name: the words don't tell which, so nothing may guess.
 */
export interface NameSaid {
  readonly location: QuoteLocation;
  readonly kinds: readonly EntityKind[];
}

/** The longest name looked for, in words: "Coastal Power Systems Site rollout" is five. */
const MAX_NAME_WORDS = 7;

const KIND_ORDER: readonly EntityKind[] = ["company", "contact", "deal"];

const CAPITAL = /^[\p{Lu}\p{N}]/u;
const POSSESSIVE = /['’]s$/iu;

function kindsNamed(text: string, index: LinkIndex): EntityKind[] {
  const kinds = new Set(
    (index.byForm.get(normalizeName(text)) ?? []).map((record) => record.entity.kind),
  );
  // Words that name a company also name its deals (spec §4.3), and the company is what was said.
  if (kinds.has("company")) kinds.delete("deal");
  return KIND_ORDER.filter((kind) => kinds.has(kind));
}

function overlap(a: QuoteLocation, b: QuoteLocation): boolean {
  return (
    a.utterance.utteranceId === b.utterance.utteranceId &&
    a.span[0] < b.span[1] &&
    b.span[0] < a.span[1]
  );
}

/**
 * The names said in the turn, in order: those the model quoted for the turn's other proposals
 * (`quoted`), then every record name found in the words, longest first at each word, so "Acme
 * Dynamics" isn't also "Acme". A one-word name must be capitalized, or a company called Beacon
 * would be named by every beacon.
 */
export function namesSaid(
  utterances: readonly UtteranceFinalV2[],
  index: LinkIndex,
  quoted: readonly MentionInput[] = [],
): NameSaid[] {
  const names: NameSaid[] = [];
  const add = (name: NameSaid) => {
    if (!names.some((other) => overlap(other.location, name.location))) names.push(name);
  };
  for (const mention of quoted) {
    const location = mention.kind === null ? null : locateQuote(mention.text, utterances);
    if (location !== null && mention.kind !== null) add({ location, kinds: [mention.kind] });
  }
  for (const utterance of utterances) {
    const spans = wordSpans(utterance.text);
    let at = 0;
    while (at < spans.length) {
      let size = Math.min(MAX_NAME_WORDS, spans.length - at);
      for (; size > 0; size--) {
        const start = spans[at]?.[0] ?? 0;
        const written = utterance.text.slice(start, spans[at + size - 1]?.[1] ?? start);
        const text = written.replace(POSSESSIVE, "");
        if (size === 1 && !CAPITAL.test(text)) continue;
        const kinds = kindsNamed(text, index);
        if (kinds.length === 0) continue;
        add({ location: { utterance, span: [start, start + text.length], match: "exact" }, kinds });
        break;
      }
      at += Math.max(size, 1);
    }
  }
  const order = new Map(utterances.map((utterance, n) => [utterance.utteranceId, n]));
  const position = ({ location }: NameSaid) => order.get(location.utterance.utteranceId) ?? 0;
  return names.sort((a, b) => position(a) - position(b) || a.location.span[0] - b.location.span[0]);
}

/** The companies among them, those that can only be companies, as the linker takes what else was said in the turn. */
export function companiesSaid(names: readonly NameSaid[]): MentionInput[] {
  return names
    .filter(({ kinds }) => kinds.length === 1 && kinds[0] === "company")
    .map((name) => ({ text: spanText(name.location), kind: "company", companyText: null }));
}

/** Whether a name sits inside a quote. */
export function within(name: NameSaid, quote: QuoteLocation): boolean {
  return (
    name.location.utterance.utteranceId === quote.utterance.utteranceId &&
    name.location.span[0] >= quote.span[0] &&
    name.location.span[1] <= quote.span[1]
  );
}
