import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import {
  DeviceKeyStore,
  indexedDbBackend,
  type KeyBackend,
  memoryBackend,
  type SecretRecord,
} from "../src/device-store";
import * as v1 from "./support/device-store-v1";

// Synthetic keys, in no provider's real shape.
const SECRET = "sk-test-0123456789abcdefghijklmnopqrstuvwxyzABCD";
const OTHER = "made-up-key-for-ben-9876543210-WXYZ";
const ANA = "user_ana";
const BEN = "user_ben";
const fixedNow = () => new Date("2026-11-15T12:00:00.000Z");
const at = (iso: string) => () => new Date(iso);

describe.each([
  ["memory", async () => memoryBackend()],
  ["IndexedDB", async () => indexedDbBackend(new IDBFactory())],
])("DeviceKeyStore on %s", (_name, makeBackend: () => Promise<KeyBackend>) => {
  it("round-trips a key and lists only metadata", async () => {
    const store = await DeviceKeyStore.open({
      owner: ANA,
      backend: await makeBackend(),
      now: fixedNow,
    });
    const meta = await store.put("openai", "default", `  ${SECRET}  `);
    expect(meta).toEqual({
      provider: "openai",
      label: "default",
      last4: "ABCD",
      addedAt: "2026-11-15T12:00:00.000Z",
    });
    expect(await store.get("openai", "default")).toBe(SECRET);
    expect(await store.list()).toEqual([meta]);
    expect(JSON.stringify(await store.list())).not.toContain(SECRET);
  });

  it("stores only ciphertext", async () => {
    const backend = await makeBackend();
    const store = await DeviceKeyStore.open({ owner: ANA, backend });
    await store.put("deepgram", "default", SECRET);
    const [record] = await backend.listSecrets();
    const stored = new TextDecoder().decode(record?.ciphertext);
    expect(stored).not.toContain(SECRET);
    expect(stored).not.toContain(SECRET.slice(0, 12));
  });

  it("keeps the device key non-extractable", async () => {
    const backend = await makeBackend();
    await DeviceKeyStore.open({ owner: ANA, backend });
    const key = await backend.getDeviceKey();
    expect(key?.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("raw", key as CryptoKey)).rejects.toThrow();
  });

  it("agrees on one device key when two tabs open an empty store at once", async () => {
    const backend = await makeBackend();
    const [first, second] = await Promise.all([
      DeviceKeyStore.open({ owner: ANA, backend }),
      DeviceKeyStore.open({ owner: ANA, backend }),
    ]);
    await first.put("groq", "default", SECRET);
    expect(await second.get("groq", "default")).toBe(SECRET);
    const later = await DeviceKeyStore.open({ owner: ANA, backend });
    expect(await later.get("groq", "default")).toBe(SECRET);
  });

  it("refuses a ciphertext moved into another slot", async () => {
    const backend = await makeBackend();
    const store = await DeviceKeyStore.open({ owner: ANA, backend });
    await store.put("openai", "work", SECRET);
    const [record] = (await backend.listSecrets()) as [SecretRecord];
    await backend.putSecret({
      ...record,
      id: JSON.stringify([ANA, "openai", "personal"]),
      label: "personal",
    });
    await expect(store.get("openai", "personal")).rejects.toThrow();
  });

  it("records when a key was validated and rejects empty keys", async () => {
    const store = await DeviceKeyStore.open({
      owner: ANA,
      backend: await makeBackend(),
      now: fixedNow,
    });
    await store.put("anthropic", "default", SECRET);
    await store.markValidated("anthropic", "default");
    expect((await store.list())[0]?.validatedAt).toBe("2026-11-15T12:00:00.000Z");
    await expect(store.put("anthropic", "blank", "   ")).rejects.toThrow("empty");
  });

  describe("a key belongs to the person who saved it", () => {
    it("refuses to open for nobody", async () => {
      await expect(
        DeviceKeyStore.open({ owner: "", backend: await makeBackend() }),
      ).rejects.toThrow("owner");
    });

    it("shows and opens nobody else's, and finds them again for the same person", async () => {
      const backend = await makeBackend();
      const ana = await DeviceKeyStore.open({ owner: ANA, backend });
      await ana.put("groq", "default", SECRET);

      const ben = await DeviceKeyStore.open({ owner: BEN, backend });
      expect(await ben.list()).toEqual([]);
      expect(await ben.get("groq", "default")).toBeUndefined();

      // The same slot is free for him, and what he does there never reaches hers.
      await ben.put("groq", "default", OTHER);
      await ben.markValidated("groq", "default");
      expect(await ben.get("groq", "default")).toBe(OTHER);
      await ben.remove("groq", "default");
      expect(await ben.list()).toEqual([]);

      const back = await DeviceKeyStore.open({ owner: ANA, backend });
      expect(await back.get("groq", "default")).toBe(SECRET);
      expect((await back.list())[0]?.validatedAt).toBeUndefined();
    });

    it("won't decrypt a key relabelled as somebody else's", async () => {
      const backend = await makeBackend();
      const ana = await DeviceKeyStore.open({ owner: ANA, backend });
      await ana.put("groq", "default", SECRET);
      const [record] = (await backend.listSecrets()) as [SecretRecord];
      await backend.putSecret({
        ...record,
        id: JSON.stringify([BEN, "groq", "default"]),
        owner: BEN,
      });
      const ben = await DeviceKeyStore.open({ owner: BEN, backend });
      await expect(ben.get("groq", "default")).rejects.toThrow();
    });

    it("keeps apart people and labels that would spell the same text run together", async () => {
      const backend = await makeBackend();
      const one = await DeviceKeyStore.open({ owner: "a", backend });
      const two = await DeviceKeyStore.open({ owner: 'a","groq', backend });
      await one.put("groq", 'x","y', SECRET);
      await two.put("groq", "y", OTHER);
      expect(await one.get("groq", 'x","y')).toBe(SECRET);
      expect(await two.get("groq", "y")).toBe(OTHER);
      expect(await one.list()).toHaveLength(1);
      expect(await two.list()).toHaveLength(1);
    });

    it("removes all of one person's keys, and only theirs", async () => {
      const backend = await makeBackend();
      const ana = await DeviceKeyStore.open({ owner: ANA, backend });
      const ben = await DeviceKeyStore.open({ owner: BEN, backend });
      await ana.put("groq", "default", SECRET);
      await ana.put("deepgram", "work", SECRET);
      await ben.put("groq", "default", OTHER);

      await ana.removeAll();
      expect(await ana.list()).toEqual([]);
      expect((await backend.listSecrets()).map((record) => record.owner)).toEqual([BEN]);
      expect(await ben.get("groq", "default")).toBe(OTHER);

      await ben.removeAll();
      expect(await backend.listSecrets()).toEqual([]);
      // She can save one again: the device key is still there to encrypt it.
      await ana.put("groq", "default", SECRET);
      expect(await ana.get("groq", "default")).toBe(SECRET);
    });
  });
});

/** One browser's storage, as the old code and the new code each open it. */
async function browser() {
  const factory = new IDBFactory();
  return {
    before: async (now?: () => Date) =>
      v1.DeviceKeyStore.open({
        backend: await v1.indexedDbBackend(factory),
        ...(now ? { now } : {}),
      }),
    after: async (owner: string) =>
      DeviceKeyStore.open({ owner, backend: await indexedDbBackend(factory) }),
    backend: () => indexedDbBackend(factory),
  };
}

describe("keys saved before keys had owners", () => {
  it("go to the person signed in when the new code first runs, dates and all", async () => {
    const { before, after, backend } = await browser();
    const old = await before(at("2026-12-01T09:00:00.000Z"));
    await old.put("deepgram", "default", SECRET);
    await old.put("groq", "work: EU", OTHER);
    await old.markValidated("groq", "work: EU");
    const listed = await old.list();
    expect(listed).toHaveLength(2);

    const ana = await after(ANA);
    expect(await ana.list()).toEqual(listed);
    expect(await ana.get("deepgram", "default")).toBe(SECRET);
    expect(await ana.get("groq", "work: EU")).toBe(OTHER);

    // Nothing is left for the next person to take, and nothing is there twice.
    expect((await (await backend()).listSecrets()).map((record) => record.owner)).toEqual([
      ANA,
      ANA,
    ]);
    const ben = await after(BEN);
    expect(await ben.list()).toEqual([]);
    expect(await ben.get("deepgram", "default")).toBeUndefined();

    const back = await after(ANA);
    expect(await back.list()).toEqual(listed);
    expect(await back.get("deepgram", "default")).toBe(SECRET);
  });

  it("never go to anybody else, even one an old tab saves after the upgrade", async () => {
    const { before, after, backend } = await browser();
    // Ana opens Earshot first. There's nothing to take yet.
    await after(ANA);
    // A tab she left open from before the upgrade still saves keys without an owner.
    await (await before()).put("groq", "default", SECRET);

    const ben = await after(BEN);
    expect(await ben.list()).toEqual([]);
    expect(await ben.get("groq", "default")).toBeUndefined();
    // Not his to remove, either.
    await ben.removeAll();
    expect(await (await backend()).listSecrets()).toHaveLength(1);

    expect(await (await after(ANA)).get("groq", "default")).toBe(SECRET);
    expect(await (await after(BEN)).list()).toEqual([]);
  });

  it("go to one person when two open the store at the same moment", async () => {
    const { before, after } = await browser();
    await (await before()).put("groq", "default", SECRET);
    const opened = await Promise.all([after(ANA), after(BEN)]);
    const found = await Promise.all(opened.map((store) => store.get("groq", "default")));
    expect(found.filter((secret) => secret === SECRET)).toHaveLength(1);
    expect(found.filter((secret) => secret === undefined)).toHaveLength(1);
  });

  it("survive two tabs upgrading at the same moment", async () => {
    const { before, after, backend } = await browser();
    await (await before()).put("groq", "default", SECRET);
    const [one, two] = await Promise.all([after(ANA), after(ANA)]);
    expect(await one.get("groq", "default")).toBe(SECRET);
    expect(await two.get("groq", "default")).toBe(SECRET);
    expect(await (await backend()).listSecrets()).toHaveLength(1);
  });

  it("don't come back when another tab removed them during the upgrade", async () => {
    const { before, after, backend } = await browser();
    await (await before()).put("groq", "default", SECRET);
    const storage = await backend();
    const [old] = (await storage.listSecrets()) as [SecretRecord];
    const ana = await after(ANA);
    const [mine] = (await storage.listSecrets()) as [SecretRecord];
    await ana.remove("groq", "default");
    // A second tab read the old record before that, and only now gets to move it.
    await storage.moveSecret(old, mine);
    expect(await storage.listSecrets()).toEqual([]);
  });

  it("go over as the newest one when an old tab saves a key during the upgrade", async () => {
    const { before, backend } = await browser();
    const old = await before(at("2026-12-01T09:00:00.000Z"));
    await old.put("groq", "default", SECRET);
    const storage = await backend();
    let saved = false;
    const ana = await DeviceKeyStore.open({
      owner: ANA,
      backend: {
        ...storage,
        // The upgrade has read the first key by now, and is about to move it.
        moveSecret: async (from, to) => {
          if (!saved) await old.put("groq", "default", OTHER);
          saved = true;
          return storage.moveSecret(from, to);
        },
      },
    });
    expect(await ana.get("groq", "default")).toBe(OTHER);
    expect(await storage.listSecrets()).toHaveLength(1);
  });

  it("lose to a newer key in the same slot, and win over an older one", async () => {
    // A tab still running the old code can save a key after the upgrade.
    const { before, after } = await browser();
    const ana = await after(ANA);
    await ana.put("groq", "default", SECRET); // now
    await (await before(at("2026-01-01T00:00:00.000Z"))).put("groq", "default", OTHER);
    expect(await (await after(ANA)).get("groq", "default")).toBe(SECRET);

    await (await before(at("2099-01-01T00:00:00.000Z"))).put("groq", "default", OTHER);
    expect(await (await after(ANA)).get("groq", "default")).toBe(OTHER);
  });

  it("that nobody can read stay out of the list, and go when keys are removed", async () => {
    const { before, after, backend } = await browser();
    await (await before()).put("groq", "default", SECRET);
    await (await before()).put("deepgram", "default", OTHER);
    const storage = await backend();
    const broken = await storage.getSecret("groq:default");
    if (!broken) throw new Error("the old code saved nothing");
    await storage.putSecret({ ...broken, ciphertext: new ArrayBuffer(64) });

    const ana = await after(ANA);
    expect((await ana.list()).map((key) => key.provider)).toEqual(["deepgram"]);
    expect(await ana.get("deepgram", "default")).toBe(OTHER);
    await ana.removeAll();
    expect(await storage.listSecrets()).toEqual([]);
  });
});
