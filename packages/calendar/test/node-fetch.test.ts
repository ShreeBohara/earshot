// The Node fetch (../node/fetch.ts) against a name server and an https.request the tests give it:
// no test here touches DNS or the network.
import type { LookupAddress } from "node:dns";
import { EventEmitter } from "node:events";
import type https from "node:https";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  CalendarRequestFailed,
  guardedLookup,
  nodeCalendarFetch,
  type Resolve,
} from "../node/fetch";
import { fetchCalendar } from "../src/fetch";

// Addresses assembled at run time: hosts, and a path that stands in for a provider's secret.
const host = ["calendar", "example", "com"].join(".");
const elsewhere = ["feeds", "example", "net"].join(".");
const secret = `private-${"7a".repeat(16)}`;
const path = `/ical/${secret}/basic.ics`;
const address = `https://${host}${path}`;
const CALENDAR = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n";
const PUBLIC_V4 = "93.184.215.14";
const PUBLIC_V6 = "2606:4700:4700::1111";

/** A name server: each name's answers, one per lookup (the last repeats), or none. */
function names(table: Readonly<Record<string, readonly (readonly string[])[]>>) {
  const asked: string[] = [];
  const resolve: Resolve = async (hostname) => {
    const answers = table[hostname];
    const count = asked.filter((name) => name === hostname).length;
    asked.push(hostname);
    const answer = answers?.[Math.min(count, answers.length - 1)];
    if (answer === undefined) {
      throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: "ENOTFOUND" });
    }
    return answer.map((entry) => ({ address: entry, family: entry.includes(":") ? 6 : 4 }));
  };
  return { resolve, asked };
}

interface Reply {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

interface Connection {
  readonly host: string;
  readonly addresses: readonly string[];
  readonly servername: string | undefined;
  readonly headers: Readonly<Record<string, string>>;
}

/**
 * https.request as these tests have it: on `end`, it asks the lookup it was given, as
 * net.connect does with Node's default settings, and "connects" to the addresses that answers
 * with, noting them; then replies by host and path, or never when `silent`. Opens no socket.
 */
function network(replies: Readonly<Record<string, Reply>>, silent = false) {
  const connections: Connection[] = [];
  const destroyed: unknown[] = [];
  const request = ((options: https.RequestOptions) => {
    const outgoing = Object.assign(new EventEmitter(), {
      end() {
        const name = String(options.hostname);
        options.lookup?.(name, { all: true }, (error, found) => {
          if (error) {
            outgoing.emit("error", error);
            return;
          }
          connections.push({
            host: name,
            addresses: (found as LookupAddress[]).map((entry) => entry.address),
            servername: options.servername,
            headers: options.headers as Record<string, string>,
          });
          if (silent) return;
          const reply = replies[`${name}${options.path}`] ?? { status: 404 };
          const message = Object.assign(
            Readable.from(reply.body === undefined ? [] : [Buffer.from(reply.body)]),
            { statusCode: reply.status, headers: reply.headers ?? {} },
          );
          outgoing.emit("response", message);
        });
      },
      destroy(error?: Error) {
        destroyed.push(error);
        queueMicrotask(() => outgoing.emit("error", error ?? new Error("destroyed")));
      },
    });
    return outgoing;
  }) as unknown as typeof https.request;
  return { request, connections, destroyed };
}

const calendarReply: Reply = {
  status: 200,
  headers: { "content-type": "text/calendar; charset=utf-8", etag: '"v1"' },
  body: CALENDAR,
};

describe("the Node calendar fetch", () => {
  it("connects to the addresses it checked, and reads the calendar", async () => {
    const dns = names({ [host]: [[PUBLIC_V4, PUBLIC_V6]] });
    const net = network({ [`${host}${path}`]: calendarReply });
    const result = await fetchCalendar(address, {
      fetch: nodeCalendarFetch({ resolve: dns.resolve, request: net.request }),
    });
    expect(result).toEqual({ status: "ok", text: CALENDAR, etag: '"v1"', lastModified: null });
    expect(dns.asked).toEqual([host]);
    expect(net.connections).toEqual([
      {
        host,
        addresses: [PUBLIC_V4, PUBLIC_V6],
        servername: host,
        headers: expect.objectContaining({ "accept-encoding": "identity" }),
      },
    ]);
  });

  it("never connects to a name that resolves to a private or internal address", async () => {
    for (const internal of [
      "127.0.0.1",
      "10.1.2.3",
      "172.20.0.5",
      "192.168.1.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.251",
      "255.255.255.255",
      "::1",
      "::",
      "fd00::1",
      "fe80::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:a9fe:a9fe",
    ]) {
      const dns = names({ [host]: [[internal]] });
      const net = network({ [`${host}${path}`]: calendarReply });
      const result = await fetchCalendar(address, {
        fetch: nodeCalendarFetch({ resolve: dns.resolve, request: net.request }),
      });
      expect(result, internal).toEqual({ status: "error", code: "unreachable" });
      expect(net.connections, internal).toEqual([]);
    }
  });

  it("never connects to a name with any internal address among its public ones", async () => {
    const dns = names({ [host]: [[PUBLIC_V4, "10.0.0.7", PUBLIC_V6]] });
    const net = network({ [`${host}${path}`]: calendarReply });
    const result = await fetchCalendar(address, {
      fetch: nodeCalendarFetch({ resolve: dns.resolve, request: net.request }),
    });
    expect(result).toEqual({ status: "error", code: "unreachable" });
    expect(net.connections).toEqual([]);
  });

  it("looks up every redirect's name the same way", async () => {
    const dns = names({ [host]: [[PUBLIC_V4]], [elsewhere]: [["169.254.169.254"]] });
    const net = network({
      [`${host}${path}`]: { status: 302, headers: { location: `https://${elsewhere}/latest` } },
    });
    const result = await fetchCalendar(address, {
      fetch: nodeCalendarFetch({ resolve: dns.resolve, request: net.request }),
    });
    expect(result).toEqual({ status: "error", code: "unreachable" });
    expect(dns.asked).toEqual([host, elsewhere]);
    expect(net.connections.map((connection) => connection.host)).toEqual([host]);

    const fine = names({ [host]: [[PUBLIC_V4]], [elsewhere]: [[PUBLIC_V6]] });
    const followed = network({
      [`${host}${path}`]: { status: 302, headers: { location: `https://${elsewhere}/cal.ics` } },
      [`${elsewhere}/cal.ics`]: calendarReply,
    });
    expect(
      await fetchCalendar(address, {
        fetch: nodeCalendarFetch({ resolve: fine.resolve, request: followed.request }),
      }),
    ).toMatchObject({ status: "ok" });
    expect(followed.connections.map((connection) => connection.addresses)).toEqual([
      [PUBLIC_V4],
      [PUBLIC_V6],
    ]);
  });

  it("connects to what each lookup checked, though the name is re-pointed after it", async () => {
    // Rebinding: public when first asked, loopback after. The first request connects to the
    // address its own lookup checked; the redirect's lookup sees loopback, and is refused.
    const dns = names({ [host]: [[PUBLIC_V4], ["127.0.0.1"]] });
    const net = network({
      [`${host}${path}`]: { status: 307, headers: { location: `https://${host}/again.ics` } },
      [`${host}/again.ics`]: calendarReply,
    });
    const result = await fetchCalendar(address, {
      fetch: nodeCalendarFetch({ resolve: dns.resolve, request: net.request }),
    });
    expect(result).toEqual({ status: "error", code: "unreachable" });
    expect(net.connections.map((connection) => connection.addresses)).toEqual([[PUBLIC_V4]]);
  });

  it("gives up at the deadline, and stops the request", async () => {
    const dns = names({ [host]: [[PUBLIC_V4]] });
    const net = network({}, true);
    const result = await fetchCalendar(address, {
      fetch: nodeCalendarFetch({ resolve: dns.resolve, request: net.request }),
      timeoutMs: 20,
    });
    expect(result).toEqual({ status: "error", code: "timeout" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(net.destroyed).toHaveLength(1);
  });

  it("fails in words that name no address", async () => {
    const send = (resolve: Resolve) =>
      nodeCalendarFetch({ resolve, request: network({}).request })(new Request(address));
    const errors = [
      await send(names({}).resolve).catch((error: unknown) => error),
      await send(names({ [host]: [["127.0.0.1"]] }).resolve).catch((error: unknown) => error),
    ];
    expect(errors.map((error) => (error as CalendarRequestFailed).code)).toEqual([
      "EARSHOT_REQUEST_FAILED",
      "EARSHOT_ADDRESS_REFUSED",
    ]);
    for (const error of errors) {
      expect(error).toBeInstanceOf(CalendarRequestFailed);
      const text = `${(error as Error).message} ${JSON.stringify(error)}`;
      for (const part of [host, secret, "127.0.0.1"]) expect(text).not.toContain(part);
    }
  });

  it("sends only GETs over HTTPS", async () => {
    const net = network({ [`${host}${path}`]: calendarReply });
    const fetch = nodeCalendarFetch({
      resolve: names({ [host]: [[PUBLIC_V4]] }).resolve,
      request: net.request,
    });
    await expect(fetch(new Request(`http://${host}${path}`))).rejects.toBeInstanceOf(
      CalendarRequestFailed,
    );
    await expect(fetch(new Request(address, { method: "POST" }))).rejects.toBeInstanceOf(
      CalendarRequestFailed,
    );
    expect(net.connections).toEqual([]);
  });

  it("is refused by Node's own https.request before it connects", async () => {
    // https.request asks the lookup given it, so a refused name never reaches a socket (or DNS).
    const dns = names({ [host]: [["127.0.0.1"]] });
    const error = await nodeCalendarFetch({ resolve: dns.resolve })(new Request(address)).catch(
      (failure: unknown) => failure,
    );
    expect(dns.asked).toEqual([host]);
    expect((error as CalendarRequestFailed).code).toBe("EARSHOT_ADDRESS_REFUSED");
  });
});

describe("guardedLookup", () => {
  const lookup = (answer: readonly string[], options: { all?: boolean; family?: number }) =>
    new Promise<unknown>((resolve) => {
      guardedLookup(names({ [host]: [answer] }).resolve)(host, options, (error, found, family) =>
        resolve(error ? (error as CalendarRequestFailed).code : { found, family }),
      );
    });

  it("answers as net.connect asks: every address, or the first, of a family", async () => {
    expect(await lookup([PUBLIC_V4, PUBLIC_V6], { all: true })).toEqual({
      found: [
        { address: PUBLIC_V4, family: 4 },
        { address: PUBLIC_V6, family: 6 },
      ],
      family: undefined,
    });
    expect(await lookup([PUBLIC_V4, PUBLIC_V6], {})).toEqual({ found: PUBLIC_V4, family: 4 });
    expect(await lookup([PUBLIC_V4, PUBLIC_V6], { family: 6 })).toEqual({
      found: PUBLIC_V6,
      family: 6,
    });
    expect(await lookup([PUBLIC_V6], { family: 4 })).toBe("EARSHOT_ADDRESS_REFUSED");
    expect(await lookup([], { all: true })).toBe("EARSHOT_ADDRESS_REFUSED");
    expect(await lookup([PUBLIC_V4, "::ffff:10.0.0.1"], { all: true })).toBe(
      "EARSHOT_ADDRESS_REFUSED",
    );
  });
});
