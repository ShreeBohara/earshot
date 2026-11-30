// In-memory outbox for ordered, idempotent session messages.
import type { ClientMessage } from "@earshot/core";

/** Client messages that change the session, each with a msgId. `hello` and `ack` aren't kept. */
export type OutboxMessage = Exclude<ClientMessage, { t: "hello" } | { t: "ack" }>;

export type OutboxItem = OutboxMessage;

interface Entry {
  readonly item: OutboxItem;
  /** Sent on the current socket and not yet answered. */
  sent: boolean;
}

export class Outbox {
  readonly #entries = new Map<string, Entry>(); // insertion order is send order

  get size(): number {
    return this.#entries.size;
  }

  has(msgId: string): boolean {
    return this.#entries.has(msgId);
  }

  /** Adds a message at the back. */
  add(message: OutboxMessage): void {
    if (this.#entries.has(message.msgId)) throw new Error("a msgId is used once");
    this.#entries.set(message.msgId, { item: message, sent: false });
  }

  /** Removes a message, acknowledged or refused. */
  remove(msgId: string): OutboxItem | undefined {
    const entry = this.#entries.get(msgId);
    this.#entries.delete(msgId);
    return entry?.item;
  }

  /** Messages not yet sent on the current socket, in order. */
  unsent(): string[] {
    return [...this.#entries].filter(([, entry]) => !entry.sent).map(([msgId]) => msgId);
  }

  markSent(msgId: string): void {
    const entry = this.#entries.get(msgId);
    if (entry) entry.sent = true;
  }

  /** Marks messages to send again: all of them (a new socket), or the given ones. */
  markUnsent(msgIds?: Iterable<string>): void {
    for (const msgId of msgIds ?? this.#entries.keys()) {
      const entry = this.#entries.get(msgId);
      if (entry) entry.sent = false;
    }
  }

  /** Messages sent on the current socket and still unanswered. */
  inFlight(): string[] {
    return [...this.#entries].filter(([, entry]) => entry.sent).map(([msgId]) => msgId);
  }

  /** The frame for one message for the session socket. */
  frame(msgId: string): string {
    const entry = this.#entries.get(msgId);
    if (!entry) throw new Error("no such message in the outbox");
    return JSON.stringify(entry.item);
  }

  /** The messages waiting, in order, never with a key. */
  items(): OutboxItem[] {
    return [...this.#entries.values()].map((entry) => entry.item);
  }

  /** Drops everything: the session is over, or this client is. */
  clear(): void {
    this.#entries.clear();
  }
}
