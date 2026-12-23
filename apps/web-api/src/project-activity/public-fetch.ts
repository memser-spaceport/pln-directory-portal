import { lookup } from 'dns/promises';
import { BlockList, isIP } from 'net';

const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const IPV4_RANGES: [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];
const IPV6_RANGES: [string, number][] = [
  ['::', 96],
  ['::ffff:0:0', 96],
  ['64:ff9b::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
];
// One list per family: BlockList also matches an IPv4 address against the IPv4-mapped IPv6 range.
const NOT_PUBLIC_IPV4 = new BlockList();
const NOT_PUBLIC_IPV6 = new BlockList();
IPV4_RANGES.forEach(([net, prefix]) => NOT_PUBLIC_IPV4.addSubnet(net, prefix, 'ipv4'));
IPV6_RANGES.forEach(([net, prefix]) => NOT_PUBLIC_IPV6.addSubnet(net, prefix, 'ipv6'));

/** The address is loopback, private, link-local or otherwise not on the public internet. */
export class NonPublicAddressError extends Error {}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !NOT_PUBLIC_IPV4.check(address, 'ipv4');
  return family === 6 && !NOT_PUBLIC_IPV6.check(address, 'ipv6');
}

async function assertPublic(url: URL): Promise<void> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new NonPublicAddressError(`Not a web address: ${url.protocol}`);
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map(({ address }) => address);
  if (addresses.length === 0 || !addresses.every(isPublicAddress)) {
    throw new NonPublicAddressError(`Not a public address: ${host}`);
  }
}

/**
 * `fetch` for links that members typed: it refuses hosts that resolve to a non-public address, on the first request and
 * on every redirect.
 */
export function createPublicFetch(fetchImpl: typeof fetch = fetch): typeof fetch {
  return (async (input: string | URL, init?: RequestInit) => {
    let url = new URL(String(input));
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      await assertPublic(url);
      const response = await fetchImpl(url.toString(), { ...init, redirect: 'manual' });
      const location = REDIRECT_STATUSES.has(response.status) ? response.headers.get('location') : null;
      if (!location) return response;
      await response.body?.cancel().catch(() => undefined);
      url = new URL(location, url);
    }
    throw new Error('Too many redirects');
  }) as typeof fetch;
}
