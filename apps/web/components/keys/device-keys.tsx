"use client";

import {
  type DeviceKeyStore,
  isProviderId,
  PROVIDERS,
  type Provider,
  type ProviderId,
  type StoredKeyMeta,
} from "@earshot/keys";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { formatDate, formatRelative } from "@/lib/format";
import { checkKey } from "@/lib/keys/client";
import { requestPersistenceOnce } from "@/lib/keys/device-storage";
import { nextProvider, OFFERED_PROVIDERS, unusedKeyNote } from "@/lib/keys/needs";
import { describeProblem } from "@/lib/keys/reasons";
import { savedKeys } from "@/lib/keys/saved";
import type { KeyProblem } from "@/lib/keys/types";
import {
  AddKeyForm,
  type AddKeyOutcome,
  type AddKeyValues,
  type ProviderOption,
} from "./add-key-form";
import { DebriefNeeds } from "./debrief-needs";
import { KeyList, type KeyListItem } from "./key-list";
import type { KeyStatus } from "./key-status";
import { useKeysPerson } from "./saved-keys-provider";

const USES: Record<Provider["use"], string> = {
  llm: "language models",
  stt: "speech-to-text",
  "llm+speech": "models and speech",
};

/** The providers a debrief can run on, for the add form. */
export const PROVIDER_OPTIONS: readonly ProviderOption[] = OFFERED_PROVIDERS.map(({ id }) => ({
  id,
  name: PROVIDERS[id].name,
  use: USES[PROVIDERS[id].use],
}));

/** A provider's display name, or its id when Earshot no longer knows it. */
export function providerName(id: string): string {
  return isProviderId(id) ? PROVIDERS[id].name : id;
}

const slotId = (provider: string, label: string) => `${provider}:${label}`;

type DeviceKeys =
  | { status: "loading" }
  | { status: "unavailable" }
  /** This browser stopped being this person's while the page was open. */
  | { status: "closed" }
  | { status: "ready"; keys: readonly StoredKeyMeta[] };

type DeviceKeysApi = {
  state: DeviceKeys;
  /** Saves a key that just passed a check, replacing any key in the same slot. */
  save(provider: ProviderId, label: string, key: string, checked: boolean): Promise<boolean>;
  remove(provider: ProviderId, label: string): Promise<boolean>;
  /** Decrypts a key in memory for one request. Never keep the result. */
  reveal(provider: ProviderId, label: string): Promise<string | undefined>;
  markChecked(provider: ProviderId, label: string): Promise<void>;
};

const DeviceKeysContext = createContext<DeviceKeysApi | null>(null);

const CLOSED: DeviceKeys = { status: "closed" };

/**
 * The signed-in person's keys in this browser (`DeviceKeyStore`: AES-GCM in IndexedDB, under a key
 * JavaScript can't read), shared by the panels on the Keys page. It holds metadata in state, never a
 * key, and asks lib/keys/saved.ts before every use whether the keys are still theirs to use here.
 */
export function DeviceKeysProvider({ children }: { children: ReactNode }) {
  const person = useKeysPerson();
  const [read, setRead] = useState<DeviceKeys>({ status: "loading" });
  const state: DeviceKeys = person === null ? CLOSED : read;

  useEffect(() => {
    if (person === null) return;
    let cancelled = false;
    (async () => {
      let next: DeviceKeys;
      try {
        const store = await savedKeys.of(person);
        next = store ? { status: "ready", keys: await store.list() } : { status: "unavailable" };
      } catch {
        // No IndexedDB (some private windows), or WebCrypto refused.
        next = { status: "unavailable" };
      }
      if (!cancelled) setRead(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [person]);

  /** Changes the store and reads it again. False when it isn't there to change, or it failed. */
  const change = useCallback(
    async (work: (store: DeviceKeyStore) => Promise<unknown>): Promise<boolean> => {
      try {
        const store = person === null ? undefined : await savedKeys.of(person);
        if (!store) return false;
        await work(store);
        setRead({ status: "ready", keys: await store.list() });
        return true;
      } catch {
        return false;
      }
    },
    [person],
  );

  const api = useMemo<DeviceKeysApi>(
    () => ({
      state,
      save: (provider, label, key, checked) =>
        change(async (store) => {
          await store.put(provider, label, key);
          // A key is kept on this device now: ask the browser, once, to keep the site's storage.
          void requestPersistenceOnce();
          if (checked) await store.markValidated(provider, label);
        }),
      remove: (provider, label) => change((store) => store.remove(provider, label)),
      reveal: async (provider, label) =>
        person === null ? undefined : (await savedKeys.of(person))?.get(provider, label),
      markChecked: async (provider, label) => {
        await change((store) => store.markValidated(provider, label));
      },
    }),
    [state, person, change],
  );

  return <DeviceKeysContext.Provider value={api}>{children}</DeviceKeysContext.Provider>;
}

export function useDeviceKeys(): DeviceKeysApi {
  const api = useContext(DeviceKeysContext);
  if (!api) throw new Error("useDeviceKeys needs a <DeviceKeysProvider> above it");
  return api;
}

/** A sentence for a failed submit or check. */
function problemMessage(problem: KeyProblem, provider: string, retryAfterSeconds?: number) {
  return describeProblem(problem, {
    provider,
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  }).message;
}

/** "Added Nov 15, 2026 · last passed a check 3 minutes ago". */
function metaLine(addedAt: string, checkedAt: string | undefined, now: Date): string {
  const added = `Added ${formatDate(addedAt)}`;
  return checkedAt ? `${added} · last passed a check ${formatRelative(checkedAt, now)}` : added;
}

/** The keys in this browser: list, check again, remove, and add (checked first, then saved). */
export function DeviceKeysPanel() {
  const device = useDeviceKeys();
  const [uncheckable, setUncheckable] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<Record<string, KeyStatus>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");

  if (device.state.status === "loading") {
    return <p className="text-muted-foreground text-sm">Loading the keys on this device…</p>;
  }
  if (device.state.status === "closed") {
    return (
      <p
        role="status"
        className="rounded-lg border border-state-conflict-border bg-state-conflict-bg px-3 py-2 text-sm text-state-conflict-text"
      >
        You signed out in another tab, or somebody else signed in there, so your keys are closed
        here.{" "}
        <a
          href="/settings/keys"
          className="rounded-sm underline underline-offset-4 outline-none focus-visible:focus-ring"
        >
          Reload this page
        </a>
      </p>
    );
  }
  if (device.state.status === "unavailable") {
    return (
      <p className="rounded-lg border border-state-conflict-border bg-state-conflict-bg px-3 py-2 text-sm text-state-conflict-text">
        This browser can&apos;t store keys: its storage is turned off, as in some private windows.
        Open Earshot in a regular window to keep keys on this device.
      </p>
    );
  }

  const now = new Date();
  const keys = device.state.keys;
  const items: KeyListItem[] = keys.map((key) => {
    const id = slotId(key.provider, key.label);
    const unused = unusedKeyNote(key.provider);
    return {
      id,
      ...(unused ? { unused } : {}),
      providerName: providerName(key.provider),
      label: key.label,
      last4: key.last4,
      meta: metaLine(key.addedAt, key.validatedAt, now),
      status:
        statuses[id] ??
        (key.validatedAt ? { kind: "checked", at: key.validatedAt } : { kind: "unchecked" }),
    };
  });
  const setStatus = (id: string, status: KeyStatus | undefined) =>
    setStatuses(({ [id]: _previous, ...rest }) => (status ? { ...rest, [id]: status } : rest));
  const slotOf = (item: KeyListItem) =>
    keys.find((key) => slotId(key.provider, key.label) === item.id);

  async function checkAgain(item: KeyListItem) {
    const slot = slotOf(item);
    if (!slot) return;
    setStatus(item.id, { kind: "checking" });
    let key: string | undefined;
    try {
      key = await device.reveal(slot.provider, slot.label);
    } catch {
      key = undefined;
    }
    if (!key) {
      setStatus(item.id, { kind: "problem", problem: "storage" });
      setAnnouncement(`${item.providerName} key “${item.label}”: couldn't be read on this device.`);
      return;
    }
    const result = await checkKey(slot.provider, key);
    key = undefined;
    if (result.ok) {
      await device.markChecked(slot.provider, slot.label);
      setStatus(item.id, undefined);
      setAnnouncement(`${item.providerName} key “${item.label}” passed the check.`);
    } else {
      setStatus(item.id, {
        kind: "problem",
        problem: result.problem,
        ...(result.retryAfterSeconds === undefined
          ? {}
          : { retryAfterSeconds: result.retryAfterSeconds }),
      });
      setAnnouncement(
        `${item.providerName} key “${item.label}”: ${problemMessage(result.problem, item.providerName, result.retryAfterSeconds)}`,
      );
    }
  }

  async function remove(item: KeyListItem) {
    const slot = slotOf(item);
    if (!slot) return;
    setBusyId(item.id);
    const removed = await device.remove(slot.provider, slot.label);
    setBusyId(null);
    setStatus(item.id, undefined);
    setAnnouncement(
      removed
        ? `Removed the ${item.providerName} key “${item.label}” from this device.`
        : `The ${item.providerName} key “${item.label}” couldn't be removed. Try again.`,
    );
  }

  async function add(values: AddKeyValues, form: FormData): Promise<AddKeyOutcome> {
    const { provider, label } = values;
    const name = providerName(provider);
    if (!isProviderId(provider))
      return { ok: false, message: problemMessage("unknown_provider", name) };
    const result = await checkKey(provider, values.key);
    // Neither says anything about the key, so the rep may keep it unchecked.
    const unavailable =
      !result.ok && (result.problem === "unreachable" || result.problem === "upstream_error");
    const allowUnchecked =
      unavailable && uncheckable === provider && form.get("allow-unchecked") === "on";
    if (!result.ok && !allowUnchecked) {
      setUncheckable(unavailable ? provider : null);
      return { ok: false, message: problemMessage(result.problem, name, result.retryAfterSeconds) };
    }
    if (!(await device.save(provider, label, values.key, result.ok)))
      return { ok: false, message: problemMessage("storage", name) };
    setUncheckable(null);
    setStatus(slotId(provider, label), undefined);
    const next = nextProvider([...keys, { provider }]);
    return {
      ok: true,
      ...(next ? { next } : {}),
      message: result.ok
        ? `Saved on this device: your ${name} key ending in ${result.last4}.`
        : `Saved your ${name} key on this device as unchecked.`,
    };
  }

  return (
    <div className="flex flex-col gap-6">
      <DebriefNeeds keys={keys} />
      <KeyList
        items={items}
        label="Keys on this device"
        empty="No keys on this device yet. Add one below."
        busyId={busyId}
        onCheck={checkAgain}
        onRemove={remove}
      />
      <p role="status" className="sr-only">
        {announcement}
      </p>
      <div className="flex flex-col gap-4">
        <h3 className="font-medium text-sm">Add a key to this device</h3>
        <AddKeyForm
          providers={PROVIDER_OPTIONS}
          initialProvider={nextProvider(keys) ?? undefined}
          submitLabel="Check and save"
          replaceLabel="Check and replace"
          workingLabel={(name) => `Checking the key with ${name}…`}
          keyHint={(name) =>
            `Earshot checks it with ${name} once, then encrypts it in this browser. It isn't shown again.`
          }
          extraFields={
            uncheckable && (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" name="allow-unchecked" className="mt-1" />
                If the check with {providerName(uncheckable)} still can’t be done, save its key on
                this device as unchecked. Paste the key again to continue.
              </label>
            )
          }
          existing={keys}
          onSubmit={add}
        />
      </div>
    </div>
  );
}
