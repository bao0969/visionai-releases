/**
 * Which failed-login budget an address spends.
 *
 * The ledger used to be keyed by the address exactly as the edge reported it.
 * For IPv4 that is one host. For IPv6 it is not: a single customer is routinely
 * handed a whole /64 (any VPS has one), so keying by the full address gave every
 * one of its 2^64 addresses its own five attempts, which is no limit at all.
 *
 * So IPv6 is counted per /64, the smallest block a provider normally assigns to
 * one customer. Spellings of the same address (compressed, expanded, upper case,
 * with a zone id) collapse to one key, and an IPv4-mapped IPv6 address
 * (`::ffff:203.0.113.7`) is the IPv4 host it carries, so it cannot be used as a
 * second budget for that host.
 *
 * This bounds one allocated subnet. It deliberately does not add a deployment-
 * wide ceiling: that would let anyone lock the operator out by failing on
 * purpose, and a distributed botnet is outside what a per-source limit can do.
 *
 * Anything that is not an IP address (the `local-development` placeholder that
 * trustedClientAddress returns away from production) is returned unchanged.
 */

import { isIP } from 'node:net';

/** Eight 16-bit groups, or null if the text is not a parseable IPv6 address. */
function ipv6Groups(text: string): number[] | null {
  let value = text.toLowerCase();
  const zone = value.indexOf('%');
  if (zone !== -1) value = value.slice(0, zone);

  // An embedded dotted IPv4 tail fills the last two groups.
  const lastColon = value.lastIndexOf(':');
  const tail = value.slice(lastColon + 1);
  if (tail.includes('.')) {
    if (isIP(tail) !== 4) return null;
    const [a, b, c, d] = tail.split('.').map(Number);
    value = `${value.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }

  const halves = value.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;

  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...rest]
    .map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? Number.parseInt(group, 16) : Number.NaN));
  return groups.length === 8 && groups.every(Number.isInteger) ? groups : null;
}

/** The throttle key for a client address the edge has already vouched for. */
export function loginThrottleKey(address: string): string {
  const candidate = address.trim();
  const family = isIP(candidate);
  if (family === 4) return candidate;
  if (family !== 6) return address;

  const groups = ipv6Groups(candidate);
  if (!groups) return address;

  // ::ffff:a.b.c.d is the IPv4 host a.b.c.d reached over a dual-stack socket.
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff].join('.');
  }
  return `${groups.slice(0, 4).map((group) => group.toString(16)).join(':')}::/64`;
}
