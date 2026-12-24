// What the Nova-3 and Flux adapters share.
//
// Credential: the user's own key, as the WebSocket subprotocol pair ["token", key], which is all a
// browser can send. Deepgram documents it for /v1/listen ("Using the Sec-WebSocket-Protocol", read
// 2026-12-21) and doesn't mention it for /v2/listen, Flux's path. A failed handshake reaches the
// browser as a bare close 1006, so a refused key, a network failure, and an Origin refusal look the
// same here; the Settings check (`@earshot/keys`) can tell them apart.
//
// Keyterms: one `keyterm` query parameter per term at connect; mid-stream, a Configure message
// with a `keyterms` array, which replaces the list. The server answers each with one
// ConfigureSuccess or ConfigureFailure, and refuses a second Configure sent before the first one's
// answer (CONFIGURE_ALREADY_PENDING), so updates go one at a time, and a newer list replaces one
// still waiting. An update with no answer counts as applied after a grace period, and a late failure
// still raises an error event.
import { PROVIDER_ENDPOINTS } from "@earshot/core/provider-endpoints";
import { VoiceError } from "../errors";
import { type CloseMeaning, stringField, WebSocketSttConnection } from "./connection";
import { DEEPGRAM_KEYTERM_LIMITS, prepareKeyterms } from "./keyterms";

/** The base URL the token route answers with; Nova-3 appends /v1/listen and Flux /v2/listen. */
export const DEEPGRAM_ORIGIN = new URL(PROVIDER_ENDPOINTS.deepgram.nova3Stream).origin;

/** The subprotocols that carry the user’s Deepgram key directly. */
export function deepgramProtocols(deviceKey: string): readonly string[] {
  return ["token", deviceKey];
}

/** Adds one `keyterm` parameter per term, after Deepgram's limits. */
export function appendKeyterms(params: URLSearchParams, keyterms: readonly string[]): void {
  for (const term of prepareKeyterms(keyterms, DEEPGRAM_KEYTERM_LIMITS).terms) {
    params.append("keyterm", term);
  }
}

/** Seconds, as Deepgram reports times, to ms. */
export function secondsToMs(seconds: number | undefined): number {
  return seconds === undefined ? 0 : seconds * 1000;
}

export function deepgramCloseMeaning(code: number): CloseMeaning {
  if (code === 1008) return { code: "bad_request", retryable: true }; // DATA-0000: undecodable audio
  if (code === 1011) return { code: "connection_lost", retryable: true }; // NET-0000 / NET-0001
  if (code >= 4000 && code < 5000) return { code: "provider_error", retryable: true };
  return { code: "connection_lost", retryable: true };
}

interface PendingConfigure {
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
  settled: boolean;
  timer: unknown;
}

export abstract class DeepgramConnection extends WebSocketSttConnection {
  /** How long an update waits for ConfigureSuccess before it counts as applied. */
  protected configureGraceMs = 3_000;
  /** Sent and unanswered, oldest first: more than one only when an answer outlasts its grace. */
  readonly #configures: PendingConfigure[] = [];
  /** The newest update, held until the one before it is settled. */
  #waiting: { terms: readonly string[]; done: PendingConfigure } | null = null;

  async updateKeyterms(terms: readonly string[]): Promise<void> {
    if (!this.isOpen) return;
    await new Promise<void>((resolve, reject) => {
      const done: PendingConfigure = { resolve, reject, settled: false, timer: undefined };
      this.#waiting?.done.resolve(); // this list replaces the one that never went out
      this.#waiting = { terms: prepareKeyterms(terms, DEEPGRAM_KEYTERM_LIMITS).terms, done };
      this.#sendWaiting();
    });
  }

  #sendWaiting(): void {
    if (!this.#waiting || this.#configures.some((sent) => !sent.settled)) return;
    const { terms, done } = this.#waiting;
    this.#waiting = null;
    if (!this.isOpen) {
      done.resolve();
      return;
    }
    done.timer = this.clock.setTimeout(() => {
      // Stays queued, so the next reply still pairs with the update it answers.
      if (!done.settled) {
        done.settled = true;
        done.resolve();
        this.#sendWaiting();
      }
    }, this.configureGraceMs);
    this.#configures.push(done);
    this.sendJson({ type: "Configure", keyterms: terms });
  }

  protected sendTerminate(): void {
    this.sendJson({ type: "CloseStream" });
  }

  protected closeMeaning(code: number): CloseMeaning {
    return deepgramCloseMeaning(code);
  }

  /** Handles ConfigureSuccess and ConfigureFailure; returns false for anything else. */
  protected handleConfigureReply(message: Record<string, unknown>): boolean {
    if (message.type !== "ConfigureSuccess" && message.type !== "ConfigureFailure") return false;
    const pending = this.#configures.shift();
    if (pending) this.clock.clearTimeout(pending.timer);
    if (message.type === "ConfigureFailure") {
      const reason =
        stringField(message, "code") ?? stringField(message, "description") ?? "ConfigureFailure";
      this.emit({ type: "error", code: "keyterms_rejected", message: reason, fatal: false });
      if (pending && !pending.settled) {
        pending.settled = true;
        pending.reject(
          new VoiceError("keyterms_rejected", `Deepgram refused the keyterms: ${reason}`),
        );
      }
    } else if (pending && !pending.settled) {
      pending.settled = true;
      pending.resolve();
    }
    this.#sendWaiting();
    return true;
  }

  /** An Error message from the provider, as a non-fatal error event. */
  protected handleErrorMessage(message: Record<string, unknown>): boolean {
    if (message.type !== "Error") return false;
    const reason =
      stringField(message, "description") ??
      stringField(message, "message") ??
      stringField(message, "code") ??
      "Error";
    this.emit({ type: "error", code: "provider_error", message: reason, fatal: false });
    return true;
  }
}
