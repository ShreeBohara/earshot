// The AI keys saved in this browser, as one open page may use them (ADR-0073).
//
// The store keeps each person's keys apart (`@earshot/keys/device`), but a page stays open after a
// sign-out in another tab, and it would go on using the last person's. So the browser records whose
// keys are open, in localStorage (`earshot.keys.open-for`: a user id, never a name or an email):
//
// - **The first time a page needs keys**, it records the person the server signed in for it. Only
//   that once, so a page left open from before can't take the browser back from whoever signed in
//   since. Signing in always loads a new page.
// - **Every read** checks that the record still names the page's person.
// - **Signing out**, and deleting the account, remove the record. Other tabs hear that as a
//   `storage` event (components/keys/saved-keys-provider.tsx).
//
// Where this browser won't keep the record, keys stay closed: the safe side.
import { DeviceKeyStore } from "@earshot/keys";
import { browserStorage } from "../evidence/setting";

export const KEYS_OPEN_FOR = "earshot.keys.open-for";

/** How long a sign-out or an account deletion waits for the keys to go. */
const REMOVE_WAIT_MS = 5_000;

export interface SavedKeysDeps {
  /** `localStorage`, or undefined where the browser blocks it. */
  readonly storage: () => Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined;
  readonly openStore: (owner: string) => Promise<DeviceKeyStore>;
}

/** One page's way to the keys. A person is always their user id. */
export class SavedKeys {
  readonly #deps: SavedKeysDeps;
  /** Everybody this page has recorded: one person, unless the server signed in another since. */
  readonly #recorded = new Set<string>();
  readonly #stores = new Map<string, Promise<DeviceKeyStore>>();

  constructor(deps: SavedKeysDeps) {
    this.#deps = deps;
  }

  /**
   * `person`'s keys, or undefined when this browser isn't theirs now. Ask again for every use.
   * Rejects when the browser can't store keys at all.
   */
  async of(person: string): Promise<DeviceKeyStore | undefined> {
    if (!this.#recorded.has(person)) {
      this.#recorded.add(person);
      try {
        this.#deps.storage()?.setItem(KEYS_OPEN_FOR, person);
      } catch {
        // Not recorded, so `isOpenFor` says no.
      }
    }
    const store = await this.#store(person);
    return this.isOpenFor(person) ? store : undefined;
  }

  /** Whether this browser is still `person`'s: they opened their keys last, and nobody signed out. */
  isOpenFor(person: string): boolean {
    try {
      return this.#deps.storage()?.getItem(KEYS_OPEN_FOR) === person;
    } catch {
      return false;
    }
  }

  /** Nobody's keys are open here until somebody signs in: sign-out and account deletion. */
  close(): void {
    try {
      this.#deps.storage()?.removeItem(KEYS_OPEN_FOR);
    } catch {
      // Blocked storage recorded nobody.
    }
  }

  /**
   * Removes every key `person` saved in this browser, for somebody on their way out: it closes the
   * keys too, so a key check still running can't save one afterwards. Resolves to whether they're
   * gone, within a few seconds, so stuck storage can't hold up leaving. If not, nothing is closed.
   */
  async removeAll(person: string, waitMs: number = REMOVE_WAIT_MS): Promise<boolean> {
    const removed = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), waitMs);
      this.#store(person)
        .then((store) => store.removeAll())
        .then(
          () => resolve(true),
          () => resolve(false),
        )
        .finally(() => clearTimeout(timer));
    });
    if (removed && this.isOpenFor(person)) this.close();
    return removed;
  }

  #store(person: string): Promise<DeviceKeyStore> {
    const opened = this.#stores.get(person);
    if (opened) return opened;
    const opening = this.#deps.openStore(person);
    this.#stores.set(person, opening);
    // A store that wouldn't open is tried again next time.
    opening.catch(() => this.#stores.delete(person));
    return opening;
  }
}

/** This page's keys. Nothing touches the browser until it's used, so server rendering can import it. */
export const savedKeys = new SavedKeys({
  storage: browserStorage,
  openStore: (owner) => DeviceKeyStore.open({ owner }),
});
