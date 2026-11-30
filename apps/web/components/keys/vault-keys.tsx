"use client";
import { useState } from "react";
import { formatDate, formatRelative } from "@/lib/format";
import { removeFromVault } from "@/lib/keys/client";
import { describeProblem } from "@/lib/keys/reasons";
import type { KeyProblem, VaultCredential } from "@/lib/keys/types";
import { providerName } from "./device-keys";
import { KeyList, type KeyListItem } from "./key-list";

const slotId = (provider: string, label: string) => `${provider}:${label}`;
export function VaultKeysPanel({ initialCredentials }: { initialCredentials: VaultCredential[] }) {
  const [credentials, setCredentials] = useState(initialCredentials);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [problems, setProblems] = useState<Record<string, KeyProblem>>({});
  const [announcement, setAnnouncement] = useState("");

  const now = new Date();
  const items: KeyListItem[] = credentials.map((credential) => {
    const id = slotId(credential.provider, credential.label);
    const problem = problems[id];
    const meta = `Stored ${formatDate(credential.createdAt)}${
      credential.validatedAt
        ? ` · last passed a check ${formatRelative(credential.validatedAt, now)}`
        : ""
    }`;
    return {
      id,
      providerName: providerName(credential.provider),
      label: credential.label,
      last4: credential.last4,
      meta,
      status: problem
        ? { kind: "problem", problem }
        : credential.validatedAt
          ? { kind: "checked", at: credential.validatedAt }
          : { kind: "unchecked" },
    };
  });

  async function remove(item: KeyListItem) {
    const credential = credentials.find((c) => slotId(c.provider, c.label) === item.id);
    if (!credential) return;
    setBusyId(item.id);
    const result = await removeFromVault(credential.provider, credential.label);
    setBusyId(null);
    if (result.ok) {
      setCredentials((current) => current.filter((c) => c !== credential));
      setAnnouncement(`Removed the ${item.providerName} key “${item.label}” from the server.`);
      return;
    }
    setProblems((current) => ({ ...current, [item.id]: result.problem }));
    setAnnouncement(
      `The ${item.providerName} key “${item.label}” wasn't removed. ${describeProblem(result.problem).message}`,
    );
  }

  return (
    <div>
      <KeyList
        label="Legacy keys"
        items={items}
        busyId={busyId}
        onRemove={remove}
        empty="No legacy server keys remain."
      />
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}
