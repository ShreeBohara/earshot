// On-device key storage (ADR-0009, ADR-0073). Provider keys stay in the browser, encrypted at rest
// with a non-extractable AES-GCM key that JavaScript can use but never read. A key leaves the device
// only inside a request that needs it.
//
// Every key belongs to the signed-in person who saved it, by user id. The store opens for one person
// and lists, reads and removes only theirs. Keys saved before keys had owners go to one person: the
// first to open the store after the change. The browser remembers who, so nobody else ever gets one.
import { last4, type ProviderId } from "./providers";

export interface StoredKeyMeta {
  readonly provider: ProviderId;
  readonly label: string;
  readonly last4: string;
  readonly addedAt: string;
  readonly validatedAt?: string;
}

/** What the backend persists. The secret itself only exists as `ciphertext`. */
export interface SecretRecord extends StoredKeyMeta {
  readonly id: string;
  /** Whose key it is: a user id, never a name or an email. Absent on keys saved before ADR-0073. */
  readonly owner?: string;
  /** ArrayBuffer-backed: WebCrypto rejects views over a SharedArrayBuffer. */
  readonly iv: Uint8Array<ArrayBuffer>;
  readonly ciphertext: ArrayBuffer;
}

/** Where records live: IndexedDB in the browser, a Map in tests and server rendering. */
export interface KeyBackend {
  getDeviceKey(): Promise<CryptoKey | undefined>;
  /**
   * Keeps `key` as the device key unless one is there already, in one transaction, so two tabs
   * opening at once agree on a key. Resolves to the key kept.
   */
  keepDeviceKey(key: CryptoKey): Promise<CryptoKey>;
  /**
   * Records `owner` as the one person who gets keys without an owner, unless somebody is recorded
   * already, in one transaction. Resolves to whoever it is.
   */
  keepHeir(owner: string): Promise<string>;
  getSecret(id: string): Promise<SecretRecord | undefined>;
  putSecret(record: SecretRecord): Promise<void>;
  /**
   * Replaces `from`, as it was read, with `to`, in one transaction. Does nothing when `from` is
   * gone, so a tab still upgrading can't bring back a key another tab removed. A newer key already
   * in `to`'s place stays. Resolves to false, with nothing changed, when another tab has saved a
   * key over `from` since: that one has to be read first.
   */
  moveSecret(from: SecretRecord, to: SecretRecord): Promise<boolean>;
  deleteSecret(id: string): Promise<void>;
  /** Deletes every record that `matches`, in one transaction. */
  deleteSecrets(matches: (record: SecretRecord) => boolean): Promise<void>;
  listSecrets(): Promise<SecretRecord[]>;
}

const DB_NAME = "earshot-keys";
const DEVICE_KEY_ID = "wrapping-key";
const HEIR_ID = "unowned-keys-go-to";

function settle<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Resolves once a transaction's writes are committed, so a page can be left right after. */
function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new Error("transaction aborted"));
  });
}

/** IndexedDB storage. CryptoKey objects are structured-cloneable, so the device key is stored as-is. */
export async function indexedDbBackend(
  factory: IDBFactory = globalThis.indexedDB,
  name = DB_NAME,
): Promise<KeyBackend> {
  // Still version 1 with owners: a tab from before them holds its connection open, and raising the
  // version would make everyone else wait for that tab to close.
  const opening = factory.open(name, 1);
  opening.onupgradeneeded = () => {
    opening.result.createObjectStore("device");
    opening.result.createObjectStore("secrets", { keyPath: "id" });
  };
  const db = await settle(opening);
  // A later version, or a deletion, from another tab waits on this connection: let it go.
  db.onversionchange = () => db.close();
  const read = (name: "device" | "secrets") => db.transaction(name, "readonly").objectStore(name);
  const write = async (
    name: "device" | "secrets",
    change: (store: IDBObjectStore) => void,
  ): Promise<void> => {
    const transaction = db.transaction(name, "readwrite");
    change(transaction.objectStore(name));
    await done(transaction);
  };

  /** Stores `value` at `id` unless something is there, and resolves to what's there now. */
  const keep = async <T>(id: string, value: T): Promise<T> => {
    let kept = value;
    await write("device", (device) => {
      const reading = device.get(id);
      reading.onsuccess = () => {
        if (reading.result) kept = reading.result as T;
        else device.put(value, id);
      };
    });
    return kept;
  };

  return {
    getDeviceKey: async () =>
      (await settle(read("device").get(DEVICE_KEY_ID))) as CryptoKey | undefined,
    keepDeviceKey: (key) => keep(DEVICE_KEY_ID, key),
    keepHeir: (owner) => keep(HEIR_ID, owner),
    getSecret: async (id) => (await settle(read("secrets").get(id))) as SecretRecord | undefined,
    putSecret: (record) => write("secrets", (secrets) => secrets.put(record)),
    moveSecret: async (from, to) => {
      let unchanged = true;
      await write("secrets", (secrets) => {
        const old = secrets.get(from.id);
        const place = secrets.get(to.id);
        // Requests in a transaction finish in order, so `old` has its result by now.
        place.onsuccess = () => {
          if (!old.result) return;
          unchanged = isSameSave(old.result as SecretRecord, from);
          if (!unchanged) return;
          if (!isNewer(place.result as SecretRecord | undefined, to)) secrets.put(to);
          secrets.delete(from.id);
        };
      });
      return unchanged;
    },
    deleteSecret: (id) => write("secrets", (secrets) => secrets.delete(id)),
    deleteSecrets: (matches) =>
      write("secrets", (secrets) => {
        const all = secrets.getAll();
        all.onsuccess = () => {
          for (const record of all.result as SecretRecord[])
            if (matches(record)) secrets.delete(record.id);
        };
      }),
    listSecrets: async () => (await settle(read("secrets").getAll())) as SecretRecord[],
  };
}

/** In-memory storage for tests and server rendering. Nothing persists. */
export function memoryBackend(): KeyBackend {
  let deviceKey: CryptoKey | undefined;
  let heir: string | undefined;
  const secrets = new Map<string, SecretRecord>();
  return {
    getDeviceKey: async () => deviceKey,
    keepDeviceKey: async (key) => {
      deviceKey ??= key;
      return deviceKey;
    },
    keepHeir: async (owner) => {
      heir ??= owner;
      return heir;
    },
    getSecret: async (id) => secrets.get(id),
    putSecret: async (record) => {
      secrets.set(record.id, record);
    },
    moveSecret: async (from, to) => {
      const old = secrets.get(from.id);
      if (!old) return true;
      if (!isSameSave(old, from)) return false;
      if (!isNewer(secrets.get(to.id), to)) secrets.set(to.id, to);
      secrets.delete(from.id);
      return true;
    },
    deleteSecret: async (id) => {
      secrets.delete(id);
    },
    deleteSecrets: async (matches) => {
      for (const record of [...secrets.values()]) if (matches(record)) secrets.delete(record.id);
    },
    listSecrets: async () => [...secrets.values()],
  };
}

/** Whether `current` is still the save that was `read`. Each one is encrypted with its own `iv`. */
function isSameSave(current: SecretRecord, read: SecretRecord): boolean {
  return current.iv.every((byte, index) => byte === read.iv[index]);
}

/** Whether the key already in a place was saved after `record`. The dates are ISO, so text compares. */
function isNewer(current: SecretRecord | undefined, record: SecretRecord): boolean {
  return current !== undefined && current.addedAt > record.addedAt;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Where a person keeps a key. JSON, so no label can spell somebody else's place. */
const placeOf = (owner: string, provider: ProviderId, label: string) =>
  JSON.stringify([owner, provider, label]);

/** Additional authenticated data: a ciphertext only decrypts for the person and place it's for. */
const placeAad = (place: string) => encoder.encode(`earshot:device:v2:${place}`);

/** The same, as it was before keys had owners. */
const unownedAad = (provider: ProviderId, label: string) =>
  encoder.encode(`earshot:device:v1:${provider}:${label}`);

function toMeta(record: SecretRecord): StoredKeyMeta {
  const { provider, label, last4, addedAt, validatedAt } = record;
  return validatedAt === undefined
    ? { provider, label, last4, addedAt }
    : { provider, label, last4, addedAt, validatedAt };
}

export interface DeviceKeyStoreOptions {
  /** The signed-in person whose keys these are: their user id. */
  readonly owner: string;
  readonly backend?: KeyBackend;
  readonly now?: () => Date;
}

export class DeviceKeyStore {
  readonly #owner: string;
  readonly #backend: KeyBackend;
  readonly #key: CryptoKey;
  readonly #now: () => Date;
  /** Whether keys without an owner go to this person. */
  readonly #isHeir: boolean;

  private constructor(
    owner: string,
    backend: KeyBackend,
    key: CryptoKey,
    now: () => Date,
    isHeir: boolean,
  ) {
    this.#owner = owner;
    this.#backend = backend;
    this.#key = key;
    this.#now = now;
    this.#isHeir = isHeir;
  }

  /**
   * Opens one person's keys, creating this device's non-extractable wrapping key on first use. The
   * first person to open the store gets the keys saved before keys had owners, then and later.
   */
  static async open(options: DeviceKeyStoreOptions): Promise<DeviceKeyStore> {
    if (!options.owner) throw new Error("Saved keys need an owner.");
    const backend = options.backend ?? (await indexedDbBackend());
    const key =
      (await backend.getDeviceKey()) ??
      (await backend.keepDeviceKey(
        await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
          "encrypt",
          "decrypt",
        ]),
      ));
    const isHeir = (await backend.keepHeir(options.owner)) === options.owner;
    const now = options.now ?? (() => new Date());
    const store = new DeviceKeyStore(options.owner, backend, key, now, isHeir);
    if (isHeir) await store.#takeUnowned();
    return store;
  }

  /** Metadata only: provider, label, last four characters, dates. Never the secret. */
  async list(): Promise<StoredKeyMeta[]> {
    const records = await this.#backend.listSecrets();
    return records
      .filter((record) => record.owner === this.#owner)
      .map(toMeta)
      .sort((a, b) => a.provider.localeCompare(b.provider) || a.label.localeCompare(b.label));
  }

  async put(provider: ProviderId, label: string, secret: string): Promise<StoredKeyMeta> {
    const value = secret.trim();
    if (value.length === 0) throw new Error("A key can't be empty.");
    const record = await this.#seal(value, {
      provider,
      label,
      last4: last4(value),
      addedAt: this.#now().toISOString(),
    });
    await this.#backend.putSecret(record);
    return toMeta(record);
  }

  /** Decrypts in memory for one request. Callers must not persist or log the result. */
  async get(provider: ProviderId, label: string): Promise<string | undefined> {
    const place = placeOf(this.#owner, provider, label);
    const record = await this.#backend.getSecret(place);
    return record && this.#unseal(record, placeAad(place));
  }

  async markValidated(provider: ProviderId, label: string): Promise<void> {
    const record = await this.#backend.getSecret(placeOf(this.#owner, provider, label));
    if (record)
      await this.#backend.putSecret({ ...record, validatedAt: this.#now().toISOString() });
  }

  async remove(provider: ProviderId, label: string): Promise<void> {
    await this.#backend.deleteSecret(placeOf(this.#owner, provider, label));
  }

  /**
   * Removes every key this person has here, with those meant for them that `#takeUnowned` couldn't
   * open. Other people's keys stay. So does the wrapping key: it can't be read out, and it opens
   * nothing once the keys are gone.
   */
  async removeAll(): Promise<void> {
    await this.#backend.deleteSecrets(
      ({ owner }) => owner === this.#owner || (this.#isHeir && owner === undefined),
    );
  }

  async #seal(secret: string, meta: StoredKeyMeta): Promise<SecretRecord> {
    const id = placeOf(this.#owner, meta.provider, meta.label);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: placeAad(id) },
      this.#key,
      encoder.encode(secret),
    );
    return { ...meta, id, owner: this.#owner, iv, ciphertext };
  }

  async #unseal(record: SecretRecord, additionalData: Uint8Array<ArrayBuffer>): Promise<string> {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: record.iv, additionalData },
      this.#key,
      record.ciphertext,
    );
    return decoder.decode(plain);
  }

  /**
   * Makes keys saved before keys had owners this person's, dates and all. It runs at every open, so
   * an upgrade cut short picks up where it stopped, and so does a key saved by a tab still running
   * the old code.
   */
  async #takeUnowned(): Promise<void> {
    for (const record of await this.#backend.listSecrets()) {
      if (record.owner !== undefined) continue;
      let secret: string;
      try {
        secret = await this.#unseal(record, unownedAad(record.provider, record.label));
      } catch {
        // Not written under this browser's wrapping key, so nobody can read it. `removeAll` takes it.
        continue;
      }
      const mine = await this.#seal(secret, toMeta(record));
      // An old tab just saved another key over this one. Start again, to take that one instead.
      if (!(await this.#backend.moveSecret(record, mine))) return this.#takeUnowned();
    }
  }
}
