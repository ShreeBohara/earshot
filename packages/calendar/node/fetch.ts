// The calendar fetch for Node: `next dev`, and a self-hosted Earshot later (docs/adr/0060). In a
// Worker, fetchCalendar is given workerd's own fetch, which can't reach private or internal
// addresses. Node's fetch reaches whatever a name resolves to: a public-looking name can point at
// 127.0.0.1 or 169.254.169.254, or be re-pointed between a check and the connection (DNS
// rebinding). This fetch resolves the name itself, refuses it unless every address it resolves to
// is public (../src/address.ts), and connects only to the addresses it checked: https.request asks
// the lookup it's given and connects to what that answers, so there's no second resolution to
// re-point. Each redirect fetchCalendar follows is a request of its own, through the same lookup.
// TLS is verified against the name, as for any HTTPS request. Errors never name the address.
import { promises as dns, type LookupAddress, type LookupOptions } from "node:dns";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import { isPublicAddress } from "../src/address";

/** Resolves a name to every address it has. */
export type Resolve = (hostname: string) => Promise<readonly LookupAddress[]>;

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/** The `lookup` option of `net.connect`, which https.request passes on. */
export type Lookup = (hostname: string, options: LookupOptions, callback: LookupCallback) => void;

/** Why a request failed, in words that name no address. */
export class CalendarRequestFailed extends Error {
  readonly code: "EARSHOT_ADDRESS_REFUSED" | "EARSHOT_REQUEST_FAILED";
  constructor(refused: boolean) {
    super(
      refused
        ? "The calendar address resolves to an address Earshot doesn't connect to."
        : "The calendar request failed.",
    );
    this.code = refused ? "EARSHOT_ADDRESS_REFUSED" : "EARSHOT_REQUEST_FAILED";
  }
}

const systemResolve: Resolve = (hostname) => dns.lookup(hostname, { all: true });

function familyOf(option: LookupOptions["family"]): 0 | 4 | 6 {
  if (option === 4 || option === "IPv4") return 4;
  if (option === 6 || option === "IPv6") return 6;
  return 0;
}

/**
 * A lookup for https.request: resolves the name once, and answers with its addresses only when
 * every one is public. Otherwise it fails, and the request never connects.
 */
export function guardedLookup(resolve: Resolve = systemResolve): Lookup {
  return (hostname, options, callback) => {
    const refuse = () => callback(new CalendarRequestFailed(true), "", 0);
    resolve(hostname).then(
      (found) => {
        if (found.length === 0 || !found.every((entry) => isPublicAddress(entry.address))) {
          refuse();
          return;
        }
        const family = familyOf(options.family);
        const usable = found
          .filter((entry) => family === 0 || entry.family === family)
          .map((entry) => ({ address: entry.address, family: entry.family }));
        const first = usable[0];
        if (first === undefined) refuse();
        else if (options.all) callback(null, usable);
        else callback(null, first.address, first.family);
      },
      // The resolver's own error names the host.
      () => callback(new CalendarRequestFailed(false), "", 0),
    );
  };
}

/** A response for fetchCalendar from Node's: the status, the headers, the body as a stream. */
function toResponse(message: IncomingMessage): Response {
  const status = message.statusCode ?? 0;
  if (status < 200 || status > 599) throw new CalendarRequestFailed(false);
  const headers = new Headers();
  for (const [name, value] of Object.entries(message.headers)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
  }
  if (status === 204 || status === 205 || status === 304) {
    message.resume();
    return new Response(null, { status, headers });
  }
  const body = Readable.toWeb(message) as unknown as ReadableStream<Uint8Array>;
  return new Response(body, { status, headers });
}

export interface NodeCalendarFetchOptions {
  /** Node's DNS lookup unless a test gives another: tests never touch DNS. */
  readonly resolve?: Resolve;
  /** https.request unless a test gives another: tests never touch the network. */
  readonly request?: typeof https.request;
}

/**
 * fetchCalendar's `fetch` under Node: one HTTPS GET, never following a redirect, to the public
 * addresses its name resolves to.
 */
export function nodeCalendarFetch(
  options: NodeCalendarFetchOptions = {},
): (request: Request) => Promise<Response> {
  const lookup = guardedLookup(options.resolve);
  const send = options.request ?? https.request;
  return (request) =>
    new Promise<Response>((resolve, reject) => {
      const url = new URL(request.url);
      // fetchCalendar sends only GETs of addresses it checked: https, port 443, a name.
      if (url.protocol !== "https:" || request.method !== "GET" || request.signal.aborted) {
        reject(new CalendarRequestFailed(false));
        return;
      }
      const headers: Record<string, string> = { "accept-encoding": "identity" };
      request.headers.forEach((value, name) => {
        headers[name] = value;
      });
      const outgoing = send({
        protocol: "https:",
        hostname: url.hostname,
        port: 443,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers,
        lookup,
        servername: url.hostname,
        agent: false,
      });
      const abort = () => outgoing.destroy(new CalendarRequestFailed(false));
      request.signal.addEventListener("abort", abort, { once: true });
      outgoing.on("error", (error: unknown) => {
        request.signal.removeEventListener("abort", abort);
        // A fresh error, whatever Node added to the one it passed on.
        const refused =
          error instanceof CalendarRequestFailed && error.code === "EARSHOT_ADDRESS_REFUSED";
        reject(new CalendarRequestFailed(refused));
      });
      outgoing.on("response", (message: IncomingMessage) => {
        message.on("close", () => request.signal.removeEventListener("abort", abort));
        try {
          resolve(toResponse(message));
        } catch (error) {
          message.destroy();
          reject(error);
        }
      });
      outgoing.end();
    });
}
