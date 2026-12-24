// What the CRM already holds on a session's contacts, as fingerprints (ADR-0071). The browser needs
// to know whether a contact card repeats the CRM (./known-contacts.ts), not what the CRM says, so
// `POST /api/sessions` sends it no title, email, or phone: only a hash of each, made for that one
// session and that one contact, which says yes or no to a value the browser already has. The edge
// gets none of it. Pure; the web app's server imports this file alone (`@earshot/agent/held`).
import { foldName } from "@earshot/understanding/names";

/** The fields a contact card can change, and the only ones compared. */
export const HELD_FIELDS = ["title", "email", "phone"] as const;
export type HeldField = (typeof HELD_FIELDS)[number];

/** One contact's fingerprints. A field the CRM leaves empty has none. */
export type HeldContact = Partial<Record<HeldField, string>>;

/** The session's contacts by record id, and the salt their fingerprints were made with. */
export interface HeldContacts {
  readonly salt: string;
  readonly contacts: Readonly<Record<string, HeldContact>>;
}

/** Job titles said short, in full. Only ones that can't mean anything else. */
const SHORT_TITLES: Readonly<Record<string, string>> = {
  ceo: "chief executive officer",
  cfo: "chief financial officer",
  coo: "chief operating officer",
  cto: "chief technology officer",
  vp: "vice president",
};

/**
 * "Director of Procurement", said the other way round: "procurement director". Only for a role that
 * means the same both ways. A manager of products isn't a product manager, nor a chief of staff a
 * staff chief, and "assistant to the director" says nothing about a director's own title.
 */
const ROLE_OF =
  /^(senior )?(director|head|lead|leader|vice president|senior vice president) of (?!the )(?!.*\b(?:of|to|for|at)\b)(.+)$/;

/**
 * A value in the form two spellings of it share, or null when there's nothing to compare. Capitals,
 * spacing, and punctuation never count. A title's common short forms are read in full, and
 * "Director of Procurement" as "procurement director"; a phone is its digits, less a leading 1 for North America.
 */
export function canonicalValue(field: HeldField, value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = canonicalText(field, value);
  return text === "" ? null : text;
}

function canonicalText(field: HeldField, value: string): string {
  switch (field) {
    case "title":
      return foldName(value)
        .split(" ")
        .map((word) => (Object.hasOwn(SHORT_TITLES, word) ? SHORT_TITLES[word] : word))
        .join(" ")
        .replace(ROLE_OF, (_, senior = "", role, area) => `${senior}${area} ${role}`);
    case "email":
      return value.trim().toLowerCase();
    case "phone": {
      // An extension isn't part of the number, and dropping it could match someone else's.
      if (/\p{L}/u.test(value)) return "";
      const digits = value.replace(/\D/g, "");
      return digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
    }
  }
}

/** The fingerprint of `value` as contact `entityId`'s `field`, or null for nothing to compare. */
export async function fingerprint(
  salt: string,
  entityId: string,
  field: HeldField,
  value: unknown,
): Promise<string | null> {
  const canonical = canonicalValue(field, value);
  if (canonical === null) return null;
  const text = JSON.stringify(["earshot.held.v1", salt, entityId, field, canonical]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash, 0, 12), (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

/** Fingerprints what the CRM holds on each contact, for the session `salt` names. */
export async function heldContacts(
  salt: string,
  rows: readonly ({ readonly id: string } & Readonly<Partial<Record<HeldField, unknown>>>)[],
): Promise<HeldContacts> {
  const contacts = await Promise.all(
    rows.map(async (row) => {
      const held: HeldContact = {};
      for (const field of HELD_FIELDS) {
        const print = await fingerprint(salt, row.id, field, row[field]);
        if (print !== null) held[field] = print;
      }
      return [row.id, held] as const;
    }),
  );
  return { salt, contacts: Object.fromEntries(contacts) };
}
