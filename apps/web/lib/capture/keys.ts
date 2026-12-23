// The signed-in person's keys on this device, as the capture screen needs them: metadata for the
// pickers, and a key decrypted in memory for one request. Whose keys, and when a page may use them,
// is lib/keys/saved.ts.
import type { ProviderId, StoredKeyMeta } from "@earshot/keys";
import { savedKeys } from "../keys/saved";

export interface DeviceKeySource {
  /** Rejects when this browser can't read keys, or is no longer this person's. */
  list(): Promise<StoredKeyMeta[]>;
  /** Decrypts one key. Never keep the result past the request that needs it. */
  reveal(provider: ProviderId, label: string): Promise<string | undefined>;
}

/** `person`'s keys (a user id). Nobody signed in has none. */
export function browserDeviceKeys(person: string | null, keys = savedKeys): DeviceKeySource {
  return {
    list: async () => {
      if (person === null) return [];
      const store = await keys.of(person);
      if (!store) throw new Error("this browser's keys aren't open for this person");
      return store.list();
    },
    reveal: async (provider, label) =>
      person === null ? undefined : (await keys.of(person))?.get(provider, label),
  };
}
