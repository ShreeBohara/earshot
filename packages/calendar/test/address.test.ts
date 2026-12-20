import { describe, expect, it } from "vitest";
import { ipv4Bytes, ipv6Bytes, isPublicAddress } from "../src/address";

describe("isPublicAddress", () => {
  it("allows public unicast addresses", () => {
    for (const address of [
      "93.184.215.14",
      "8.8.8.8",
      "1.1.1.1",
      "100.63.255.255",
      "100.128.0.1",
      "172.15.255.255",
      "172.32.0.1",
      "192.169.0.1",
      "223.255.255.254",
      "2606:4700:4700::1111",
      "2a00:1450:4001:82a::200e",
      "2001:4860:4860::8888",
      "::ffff:93.184.215.14",
      "::ffff:5db8:d70e",
      "64:ff9b::808:808",
      "2002:5db8:d70e::1",
    ]) {
      expect(isPublicAddress(address), address).toBe(true);
    }
  });

  // The ranges docs/threat-model.md lists, each at its edges, and as IPv6 writes the IPv4 ones.
  const refused: Readonly<Record<string, readonly string[]>> = {
    loopback: ["127.0.0.1", "127.255.255.254", "::1", "0:0:0:0:0:0:0:1"],
    unspecified: ["0.0.0.0", "0.1.2.3", "::", "0:0:0:0:0:0:0:0"],
    private: [
      "10.0.0.1",
      "10.255.255.255",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.0.1",
      "192.168.255.255",
    ],
    "link-local": ["169.254.169.254", "169.254.0.1", "fe80::1", "febf::1", "FE80::abcd"],
    "shared (CGNAT)": ["100.64.0.1", "100.127.255.255"],
    "unique local": ["fc00::1", "fd12:3456:789a::1", "fdff:ffff::1"],
    multicast: ["224.0.0.1", "239.255.255.250", "ff02::1", "ff0e::1"],
    "reserved and broadcast": ["240.0.0.1", "255.255.255.255"],
    "documentation and benchmarks": [
      "192.0.2.1",
      "198.51.100.1",
      "203.0.113.1",
      "198.18.0.1",
      "198.19.255.255",
      "192.0.0.1",
      "192.88.99.1",
      "2001:db8::1",
      "3fff::1",
    ],
    "IPv6 special blocks": ["2001::1", "2001:1ff::1", "100::1", "fec0::1", "5f00::1"],
    "IPv4-mapped": [
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::FFFF:10.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:a9fe:a9fe",
      "::ffff:100.64.0.1",
      "::ffff:192.168.1.1",
      "::ffff:0.0.0.0",
      "::ffff:224.0.0.1",
      "::ffff:255.255.255.255",
      "0:0:0:0:0:ffff:127.0.0.1",
    ],
    "IPv4-compatible": ["::127.0.0.1", "::93.184.215.14"],
    "NAT64 and 6to4 of private": [
      "64:ff9b::7f00:1",
      "64:ff9b::10.0.0.1",
      "2002:a00:1::1",
      "2002:7f00:1::",
    ],
  };
  for (const [kind, addresses] of Object.entries(refused)) {
    it(`refuses ${kind} addresses`, () => {
      for (const address of addresses) expect(isPublicAddress(address), address).toBe(false);
    });
  }

  it("refuses anything it can't read, a scoped address included", () => {
    for (const address of [
      "",
      "localhost",
      "calendar.example.com",
      "fe80::1%en0",
      "2606:4700::1111%1",
      "1.2.3",
      "1.2.3.4.5",
      "01.2.3.4",
      "1.2.3.256",
      "0x7f.0.0.1",
      "2130706433",
      ":::1",
      "1::2::3",
      "1:2:3:4:5:6:7:8:9",
      "1:2:3:4:5:6:7",
      "12345::1",
      "g::1",
      "::ffff:1.2.3",
      "1.2.3.4::",
      " 8.8.8.8",
    ]) {
      expect(isPublicAddress(address), JSON.stringify(address)).toBe(false);
    }
  });
});

describe("the address readers", () => {
  it("read IPv4 and IPv6 as their bytes", () => {
    expect(ipv4Bytes("192.168.0.1")).toEqual([192, 168, 0, 1]);
    expect(ipv6Bytes("::ffff:127.0.0.1")).toEqual([
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 127, 0, 0, 1,
    ]);
    expect(ipv6Bytes("2001:db8::8:800:200c:417a")).toEqual([
      0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0x08, 0x08, 0, 0x20, 0x0c, 0x41, 0x7a,
    ]);
    expect(ipv6Bytes("1::")).toEqual([0, 1, ...new Array(14).fill(0)]);
  });
});
