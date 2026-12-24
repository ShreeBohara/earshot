// A contact card's name and company, quoted alone (ADR-0071). Models quote more than the name: "Erin
// Vale runs their facilities". The linker compares all of that with the CRM's names, finds none like
// it, and offers a new contact for a person the CRM holds. The card's own value says which of the
// quoted words are the name. Pure.
import type { UtteranceFinalV2 } from "@earshot/core";
import { locateInText, locateQuote, spanText } from "./evidence";
import type { ToolField, ToolProposal } from "./schema";

/** After the value: a capital, a number, or "&" makes it part of a longer name. */
const GOES_ON = /^(?:[\p{L}\p{N}]|\s+[\p{Lu}\p{N}&])/u;
/** Straight before the value: a capital that may belong to the name, as in "Rose Mary Allen". */
const STARTS_BEFORE = /(?:^|\s)(\p{Lu}[\p{L}'’-]*)\s+$/u;
/** Capitals before a name that aren't part of it: "Their", "CFO", "Dr". */
const NOT_THE_NAME =
  /^(?:\p{Lu}{2,}|Dr|Mr|Mrs|Ms|And|At|But|From|Her|His|Met|My|Our|So|That|The|Their|Then|This|With)$/u;
/** Beside a company: somewhere else the person may be, or a change of company. */
const MOVES =
  /\b(?:at|to|for|with|from|by|join(?:s|ed|ing)?)\s+\p{Lu}|\b(?:left|leaves?|leaving|former(?:ly)?|previously|ex|quit|went|moved?|moving|now|not|new)\b/u;

function alone(
  field: ToolField,
  utterances: readonly UtteranceFinalV2[],
  isCompany: boolean,
): ToolField {
  const quote = locateQuote(field.quote, utterances);
  if (quote === null) return field;
  const words = spanText(quote);
  const found = locateInText(String(field.value).trim(), words);
  if (found === null) return field;
  const before = words.slice(0, found.span[0]);
  const after = words.slice(found.span[1]);
  if (before === "" && after === "") return field;
  if (/[\p{L}\p{N}]$/u.test(before) || GOES_ON.test(after)) return field;
  const [, capital] = STARTS_BEFORE.exec(before) ?? [];
  if (capital !== undefined && !NOT_THE_NAME.test(capital)) return field;
  if (isCompany && MOVES.test(`${before} … ${after}`)) return field;
  return { ...field, quote: words.slice(...found.span) };
}

/** The draft, with only the name's words quoted for a contact's name and its company. */
export function withNamesAlone<T extends ToolProposal>(
  draft: T,
  utterances: readonly UtteranceFinalV2[],
): T {
  if (draft.type !== "contact") return draft;
  const { name, company } = draft.fields;
  return {
    ...draft,
    fields: {
      ...draft.fields,
      name: alone(name, utterances, false),
      company: company && alone(company, utterances, true),
    },
  };
}
