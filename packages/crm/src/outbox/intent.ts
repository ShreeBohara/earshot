// Private job receipts. Workflows never store the material hashed here.
import { canonicalJson } from "@earshot/core";
import type { MirrorRow, SyncConnection } from "./io";

export async function fingerprint(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(value));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The store can prove that this input already had its present identity at the decision. */
export function existedAtApproval(changedAt: string | undefined, approvedAt: string): boolean {
  return changedAt !== undefined && Date.parse(changedAt) <= Date.parse(approvedAt);
}

/** Bind the CRM identity the review's job was made against, before the undo window. */
export function approvalFingerprint(
  key: string,
  connection: SyncConnection | null,
  target: MirrorRow | undefined,
  company: MirrorRow | undefined,
): Promise<string> {
  const reference = (row: MirrorRow | undefined) =>
    row ? { entityId: row.entityId, object: row.kind, id: row.externalId } : null;
  return fingerprint({
    v: 1,
    key,
    target: reference(target),
    company: reference(company),
    connection: connection && {
      id: connection.id,
      provider: connection.provider,
      account: connection.accountId,
      apiBase: connection.apiBase,
      mapping: connection.mapping,
      ...(connection.privateGrant ? { privateGrant: connection.privateGrant } : {}),
    },
  });
}
