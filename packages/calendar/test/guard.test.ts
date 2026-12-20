import { describe, expect, it } from "vitest";
import { calendarHint, parseCalendarAddress } from "../src/guard";

// Every address here is assembled at run time from parts, so no file in the repository holds
// what looks like a private calendar address.
const host = ["calendar", "example", "com"].join(".");
const secretPath = `/calendar/ical/${"a".repeat(8)}%40group/private-${"0f".repeat(16)}/basic.ics`;

describe("parseCalendarAddress", () => {
  it.each([
    ["https", `https://${host}${secretPath}`],
    ["webcal, read as https", `webcal://${host}${secretPath}`],
    ["upper-case scheme", `HTTPS://${host}${secretPath}`],
    ["port 443 written out", `https://${host}:443${secretPath}`],
    ["a trailing dot", `https://${host}.${secretPath}`],
    ["a query", `https://${host}/feed.ics?token=${"x".repeat(12)}`],
    ["a punycode name", `https://xn--bcher-kva.example/feed.ics`],
    ["a name with a digit first", `https://1password.example/feed.ics`],
  ])("accepts %s", (_, address) => {
    const checked = parseCalendarAddress(address);
    expect(checked.ok).toBe(true);
    if (checked.ok) {
      expect(checked.url.protocol).toBe("https:");
      expect(checked.url.port).toBe("");
      expect(checked.url.hash).toBe("");
    }
  });

  it.each([
    ["an empty string", "", "malformed"],
    ["not a URL", "calendar please", "malformed"],
    ["a space inside", `https://${host}/my calendar.ics`, "malformed"],
    ["a tab inside", `https://${host}/a\tb.ics`, "malformed"],
    ["a backslash", `https://${host}\\evil.example/x.ics`, "malformed"],
    ["an address too long", `https://${host}/${"a".repeat(2100)}`, "malformed"],
    ["http", `http://${host}${secretPath}`, "scheme"],
    ["ftp", `ftp://${host}/feed.ics`, "scheme"],
    ["file", "file:///etc/passwd", "scheme"],
    ["data", "data:text/calendar,BEGIN:VCALENDAR", "scheme"],
    ["javascript", "javascript:alert(1)", "scheme"],
    ["port 8443", `https://${host}:8443/feed.ics`, "port"],
    ["port 80", `https://${host}:80/feed.ics`, "port"],
    ["a user name", `https://someone@${host}/feed.ics`, "credentials"],
    ["a user and password", `https://someone:pw@${host}/feed.ics`, "credentials"],
    ["dotted IPv4", "https://127.0.0.1/feed.ics", "ip_address"],
    ["private IPv4", "https://10.0.0.8/feed.ics", "ip_address"],
    ["link-local metadata IPv4", "https://169.254.169.254/latest/meta-data", "ip_address"],
    ["decimal IPv4", "https://2130706433/feed.ics", "ip_address"],
    ["octal IPv4", "https://0177.0.0.1/feed.ics", "ip_address"],
    ["hex IPv4", "https://0x7f.0.0.1/feed.ics", "ip_address"],
    ["one hex number", "https://0x7f000001/feed.ics", "ip_address"],
    ["short dotted IPv4", "https://127.1/feed.ics", "ip_address"],
    ["IPv4 with a trailing dot", "https://127.0.0.1./feed.ics", "ip_address"],
    ["bracketed IPv6 loopback", "https://[::1]/feed.ics", "ip_address"],
    ["bracketed IPv6", "https://[2001:db8::1]/feed.ics", "ip_address"],
    ["IPv4-mapped IPv6", "https://[::ffff:127.0.0.1]/feed.ics", "ip_address"],
    ["IPv4-mapped IPv6 in hex", "https://[::ffff:7f00:1]/feed.ics", "ip_address"],
    ["localhost", "https://localhost/feed.ics", "local_name"],
    ["LOCALHOST", "https://LOCALHOST/feed.ics", "local_name"],
    ["a .localhost name", "https://calendar.localhost/feed.ics", "local_name"],
    ["a .local name", "https://printer.local/feed.ics", "local_name"],
    ["an .internal name", "https://metadata.google.internal/feed.ics", "local_name"],
    ["a .home.arpa name", "https://nas.home.arpa/feed.ics", "local_name"],
    ["a reverse-lookup name", "https://1.0.0.127.in-addr.arpa/feed.ics", "local_name"],
    ["a single label", "https://intranet/feed.ics", "single_label"],
    ["a name with a bad label", "https://-bad.example/feed.ics", "invalid_host"],
  ])("refuses %s", (_, address, reason) => {
    expect(parseCalendarAddress(address)).toEqual({ ok: false, reason });
  });
});

describe("calendarHint", () => {
  it("shows the host and the path's last four characters, never the secret", () => {
    const checked = parseCalendarAddress(`https://${host}${secretPath}`);
    if (!checked.ok) throw new Error("expected the address to pass");
    const hint = calendarHint(checked.url);
    expect(hint).toBe(`${host}/….ics`);
    expect(hint).not.toContain("private-");
  });

  it("shows only the host for a bare host, and short paths without the ellipsis", () => {
    const bare = parseCalendarAddress(`https://${host}/`);
    const short = parseCalendarAddress(`https://${host}/cal`);
    if (!bare.ok || !short.ok) throw new Error("expected the addresses to pass");
    expect(calendarHint(bare.url)).toBe(host);
    expect(calendarHint(short.url)).toBe(`${host}/…cal`);
  });

  it("leaves the query out", () => {
    const checked = parseCalendarAddress(`https://${host}/feed?token=${"s".repeat(20)}`);
    if (!checked.ok) throw new Error("expected the address to pass");
    expect(calendarHint(checked.url)).toBe(`${host}/…feed`);
  });
});
