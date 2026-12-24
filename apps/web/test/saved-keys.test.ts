import { DeviceKeyStore, memoryBackend } from "@earshot/keys";
import { afterEach, describe, expect, it, vi } from "vitest";
import { browserDeviceKeys } from "@/lib/capture/keys";
import { KEYS_OPEN_FOR, SavedKeys, type SavedKeysDeps } from "@/lib/keys/saved";

// Made up, and shaped like no provider's keys, so secret scanners leave them alone.
const SECRET = "made-up-key-for-ana-0123456789-ABCD";
const OTHER = "made-up-key-for-ben-9876543210-WXYZ";
const ANA = "01a1c6e2-0000-7000-8000-00000000a11c";
const BEN = "01a1c6e2-0000-7000-8000-000000000b0b";

/** One browser: the storage every page in it shares. */
function browser() {
  const backend = memoryBackend();
  const items = new Map<string, string>();
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
  return {
    backend,
    items,
    /** A page load. */
    page: (deps: Partial<SavedKeysDeps> = {}) =>
      new SavedKeys({
        storage: () => storage,
        openStore: (owner) => DeviceKeyStore.open({ owner, backend }),
        ...deps,
      }),
  };
}

afterEach(() => vi.useRealTimers());

describe("saved keys on a shared browser", () => {
  it("shows the next person none of the last one's keys, and gives them back to their owner", async () => {
    const shared = browser();
    const ana = shared.page();
    await (await ana.of(ANA))?.put("groq", "default", SECRET);
    ana.close();

    const ben = shared.page();
    expect(await (await ben.of(BEN))?.list()).toEqual([]);
    expect(await (await ben.of(BEN))?.get("groq", "default")).toBeUndefined();
    ben.close();

    const back = shared.page();
    expect(await (await back.of(ANA))?.get("groq", "default")).toBe(SECRET);
  });

  it("closes a page left open when another tab signs out, and it can't reopen itself", async () => {
    const shared = browser();
    const left = shared.page();
    await (await left.of(ANA))?.put("groq", "default", SECRET);

    shared.page().close();
    expect(left.isOpenFor(ANA)).toBe(false);
    expect(await left.of(ANA)).toBeUndefined();
    expect(shared.items.has(KEYS_OPEN_FOR)).toBe(false);

    // Somebody else signs in: the old page neither uses its keys nor takes the browser back.
    const ben = shared.page();
    await ben.of(BEN);
    expect(await left.of(ANA)).toBeUndefined();
    expect(ben.isOpenFor(BEN)).toBe(true);

    // It's hers again once she signs in again.
    const again = shared.page();
    await again.of(ANA);
    expect(await (await left.of(ANA))?.get("groq", "default")).toBe(SECRET);
  });

  it("closes the last person's page when their session ran out and somebody else signs in", async () => {
    const shared = browser();
    const left = shared.page();
    await (await left.of(ANA))?.put("groq", "default", SECRET);
    // Nobody signed out here: the record still said Ana.
    await shared.page().of(BEN);
    expect(await left.of(ANA)).toBeUndefined();
  });

  it("follows the server when a page's person changes without a page load", async () => {
    const shared = browser();
    const page = shared.page();
    await page.of(ANA);
    await shared.page().of(BEN);
    expect(await page.of(ANA)).toBeUndefined();
    // The page refreshed, and the server answered it as Ben.
    expect(await page.of(BEN)).toBeDefined();
  });

  const refuse = () => {
    throw new Error("storage says no");
  };
  it.each([
    ["missing", undefined],
    ["blocked", { getItem: refuse, setItem: refuse, removeItem: refuse }],
    ["full", { getItem: () => null, setItem: refuse, removeItem: () => {} }],
  ])("keeps keys closed where storage is %s", async (_name, storage) => {
    const page = browser().page({ storage: () => storage });
    expect(await page.of(ANA)).toBeUndefined();
    expect(() => page.close()).not.toThrow();
  });

  it("tries a store that wouldn't open again", async () => {
    const shared = browser();
    let tries = 0;
    const page = shared.page({
      openStore: async (owner) => {
        tries += 1;
        if (tries === 1) throw new Error("IndexedDB is busy");
        return DeviceKeyStore.open({ owner, backend: shared.backend });
      },
    });
    await expect(page.of(ANA)).rejects.toThrow("busy");
    expect(await page.of(ANA)).toBeDefined();
    await page.of(ANA);
    expect(tries).toBe(2);
  });
});

describe("removing the keys on the way out", () => {
  it("removes that person's keys and nobody else's", async () => {
    const shared = browser();
    const ana = shared.page();
    await (await ana.of(ANA))?.put("groq", "default", SECRET);
    const ben = shared.page();
    await (await ben.of(BEN))?.put("groq", "default", OTHER);
    // Even from a page this browser is no longer open for.
    expect(await ana.removeAll(ANA)).toBe(true);
    expect((await shared.backend.listSecrets()).map((record) => record.owner)).toEqual([BEN]);
    expect(await (await ben.of(BEN))?.get("groq", "default")).toBe(OTHER);
  });

  it("closes them, so a key still being checked can't be saved afterwards", async () => {
    const shared = browser();
    const page = shared.page();
    await (await page.of(ANA))?.put("groq", "default", SECRET);
    expect(await page.removeAll(ANA)).toBe(true);
    expect(await page.of(ANA)).toBeUndefined();
    expect(shared.items.has(KEYS_OPEN_FOR)).toBe(false);
  });

  it("says when they couldn't be removed, and leaves them open", async () => {
    const page = browser().page({
      openStore: async (owner) =>
        Object.assign(await DeviceKeyStore.open({ owner, backend: memoryBackend() }), {
          removeAll: () => Promise.reject(new Error("the disk is full")),
        }),
    });
    await (await page.of(ANA))?.put("groq", "default", SECRET);
    expect(await page.removeAll(ANA)).toBe(false);
    expect(await (await page.of(ANA))?.get("groq", "default")).toBe(SECRET);
  });

  it("says so where keys can't be stored at all", async () => {
    const page = browser().page({ openStore: () => Promise.reject(new Error("no IndexedDB")) });
    expect(await page.removeAll(ANA)).toBe(false);
  });

  it("doesn't wait forever for storage that's stuck", async () => {
    vi.useFakeTimers();
    const page = browser().page({ openStore: () => new Promise(() => {}) });
    const removed = page.removeAll(ANA);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await removed).toBe(false);
  });
});

describe("the keys a debrief reads", () => {
  it("are the signed-in person's, for as long as this browser is theirs", async () => {
    const shared = browser();
    const page = shared.page();
    const keys = browserDeviceKeys(ANA, page);
    await (await page.of(ANA))?.put("groq", "default", SECRET);
    expect(await keys.list()).toHaveLength(1);
    expect(await keys.reveal("groq", "default")).toBe(SECRET);
    expect(await keys.reveal("groq", "another")).toBeUndefined();

    // A debrief still running after a sign-out elsewhere finds the key gone.
    shared.page().close();
    await expect(keys.list()).rejects.toThrow();
    expect(await keys.reveal("groq", "default")).toBeUndefined();
  });

  it("are none where nobody is signed in", async () => {
    const shared = browser();
    const keys = browserDeviceKeys(null, shared.page());
    expect(await keys.list()).toEqual([]);
    expect(await keys.reveal("groq", "default")).toBeUndefined();
    expect(shared.items.size).toBe(0);
  });
});
