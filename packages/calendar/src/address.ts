// Which IP addresses a calendar fetch may connect to (docs/adr/0060): public unicast ones only.
// ./guard.ts refuses an address written as an IP, and a name that's local or internal by its form;
// but a public name can resolve to any address. The Node fetch (../node/fetch.ts) resolves the
// name itself and connects only when every address it resolves to passes this. (In a Worker,
// workerd's fetch can't reach private or internal addresses at all.) Pure string scans, no
// regular expressions.

/** An IPv4 address's four bytes, from strict dotted decimal (no leading zeros), or null. */
export function ipv4Bytes(text: string): number[] | null {
  const bytes: number[] = [];
  let value = 0;
  let digits = 0;
  for (let i = 0; i <= text.length; i++) {
    const code = i < text.length ? text.charCodeAt(i) : 46;
    if (code === 46) {
      if (digits === 0 || bytes.length === 4) return null;
      bytes.push(value);
      value = 0;
      digits = 0;
    } else if (code >= 48 && code <= 57) {
      if (digits > 0 && value === 0) return null;
      value = value * 10 + code - 48;
      digits++;
      if (value > 255) return null;
    } else {
      return null;
    }
  }
  return bytes.length === 4 ? bytes : null;
}

function hexDigit(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  const lower = code | 32;
  return lower >= 97 && lower <= 102 ? lower - 87 : -1;
}

/**
 * The 16-bit words of one side of an IPv6 address's `::` (or the whole of one without it), the
 * last of which may be an IPv4 address when `ipv4Last`; null if any isn't one.
 */
function words(text: string, ipv4Last: boolean): number[] | null {
  if (text === "") return [];
  const out: number[] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i < text.length && text.charCodeAt(i) !== 58) continue;
    const group = text.slice(start, i);
    start = i + 1;
    if (i === text.length && ipv4Last && group.indexOf(".") >= 0) {
      const v4 = ipv4Bytes(group);
      if (v4 === null) return null;
      out.push(((v4[0] ?? 0) << 8) | (v4[1] ?? 0), ((v4[2] ?? 0) << 8) | (v4[3] ?? 0));
      continue;
    }
    if (group.length === 0 || group.length > 4) return null;
    let value = 0;
    for (let k = 0; k < group.length; k++) {
      const digit = hexDigit(group.charCodeAt(k));
      if (digit < 0) return null;
      value = value * 16 + digit;
    }
    out.push(value);
  }
  return out;
}

/** An IPv6 address's sixteen bytes, `::` and a trailing IPv4 part read; null otherwise. */
export function ipv6Bytes(text: string): number[] | null {
  if (text.length < 2 || text.length > 45) return null;
  const gap = text.indexOf("::");
  let all: number[];
  if (gap < 0) {
    const read = words(text, true);
    if (read === null || read.length !== 8) return null;
    all = read;
  } else {
    if (text.indexOf("::", gap + 1) >= 0) return null;
    const head = words(text.slice(0, gap), false);
    const tail = words(text.slice(gap + 2), true);
    if (head === null || tail === null || head.length + tail.length > 7) return null;
    all = [...head, ...new Array<number>(8 - head.length - tail.length).fill(0), ...tail];
  }
  const bytes: number[] = [];
  for (const word of all) bytes.push(word >> 8, word & 0xff);
  return bytes;
}

/**
 * Whether an IPv4 address is public: not "this network" (0/8), private (10/8, 172.16/12,
 * 192.168/16), shared (CGNAT, 100.64/10), loopback (127/8), link-local (169.254/16, where cloud
 * metadata answers), multicast (224/4), reserved or broadcast (240/4), nor kept for protocols,
 * documentation or benchmarks (192.0.0/24, 192.0.2/24, 192.88.99/24, 198.18/15, 198.51.100/24,
 * 203.0.113/24).
 */
function isPublicIpv4(bytes: readonly number[]): boolean {
  const [a = 0, b = 0, c = 0] = bytes;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 192 && b === 88 && c === 99) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

/**
 * Whether an IPv6 address is public: one that carries an IPv4 address (mapped, `::ffff:0:0/96`;
 * NAT64, `64:ff9b::/96`; 6to4, `2002::/16`) is as public as that address; otherwise only global
 * unicast (`2000::/3`) is, without the blocks kept for protocols and documentation in it
 * (`2001::/23`, `2001:db8::/32`, `3fff::/20`). So unspecified, loopback, IPv4-compatible, unique
 * local (`fc00::/7`), link-local (`fe80::/10`), site-local and multicast (`ff00::/8`) are not.
 */
function isPublicIpv6(bytes: readonly number[]): boolean {
  const word = (i: number): number => ((bytes[2 * i] ?? 0) << 8) | (bytes[2 * i + 1] ?? 0);
  const zero = (from: number, to: number): boolean => {
    for (let i = from; i < to; i++) if (word(i) !== 0) return false;
    return true;
  };
  if (zero(0, 5) && word(5) === 0xffff) return isPublicIpv4(bytes.slice(12));
  if (word(0) === 0x64 && word(1) === 0xff9b && zero(2, 6)) return isPublicIpv4(bytes.slice(12));
  if (word(0) === 0x2002) return isPublicIpv4(bytes.slice(2, 6));
  if (((bytes[0] ?? 0) & 0xe0) !== 0x20) return false;
  if (word(0) === 0x2001 && (word(1) < 0x0200 || word(1) === 0x0db8)) return false;
  if (word(0) === 0x3fff && word(1) < 0x1000) return false;
  return true;
}

/**
 * Whether a resolved address (as Node's DNS lookup gives it) is one a calendar fetch may connect
 * to. Anything it can't read, a scoped address (`fe80::1%en0`) included, is not.
 */
export function isPublicAddress(address: string): boolean {
  const v4 = ipv4Bytes(address);
  if (v4 !== null) return isPublicIpv4(v4);
  const v6 = ipv6Bytes(address);
  return v6 !== null && isPublicIpv6(v6);
}
