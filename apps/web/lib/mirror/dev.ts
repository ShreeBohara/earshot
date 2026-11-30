import { externalAdapters } from "@earshot/crm/providers";
import { pollDueMirrors } from "@earshot/db";
import { type LocalCrmOptions, localConnections } from "../crm-connections/local";
import type { AppDb } from "../db/types";

const KEY = Symbol.for("earshot.dev-mirror");
type DevMirror = { tick: () => Promise<void>; stop: () => void };
/** One timer for the process-local DB, including after hot reload. Durable due times survive restarts. */
export function devMirror(options: LocalCrmOptions & { now?: () => Date }): DevMirror {
  const scope = globalThis as typeof globalThis & { [KEY]?: WeakMap<AppDb, DevMirror> };
  scope[KEY] ??= new WeakMap();
  const runners = scope[KEY];
  const existing = runners.get(options.db);
  if (existing) return existing;
  const poll = {
    ...(options.now ? { now: options.now } : {}),
    db: options.db,
    adapters: externalAdapters,
    connect: localConnections(options),
  };
  let pending: Promise<void> | null = null;
  function tick() {
    pending ??= pollDueMirrors(poll).finally(() => {
      pending = null;
    });
    return pending;
  }
  const background = () => {
    void tick().catch(() => console.warn("CRM mirror could not check for due connections"));
  };
  const timer = setInterval(background, 60_000);
  timer.unref();
  const runner = {
    tick,
    stop() {
      clearInterval(timer);
      runners.delete(options.db);
    },
  };
  runners.set(options.db, runner);
  background();
  return runner;
}
