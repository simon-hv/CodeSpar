import type { LookupAddress } from 'node:dns';
import { describe, expect, it } from 'vitest';
import {
  guardedLookup,
  isPublicAddress,
  resolvePublic,
  UnsafeAddressError,
  type Resolver,
} from './ssrf.js';

const fakeResolver =
  (table: Record<string, string[]>): Resolver =>
  async (host) => {
    const ips = table[host];
    if (!ips)
      throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
    return ips.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };

describe('isPublicAddress', () => {
  it.each([
    '127.0.0.1',
    '127.8.9.10',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.0.10', // a LAN host (the server may run on a LAN)
    '100.100.1.2', // CGNAT range (e.g. a Tailscale address)
    '169.254.169.254', // cloud metadata
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '198.18.0.1',
    '::1',
    '::',
    'fe80::1',
    'fe80::1%eth0',
    'fd7a:115c:a1e0::1', // Tailscale IPv6 (ULA)
    'fc00::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:192.168.1.1',
    '0:0:0:0:0:ffff:a00:1',
    '64:ff9b::a00:1',
    '2002:c0a8:101::1',
    '2001:db8::1',
    '[::1]',
    'not-an-ip',
    '',
  ])('refuses %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it.each([
    '1.1.1.1',
    '8.8.8.8',
    '172.32.0.1',
    '100.128.0.1',
    '2606:4700:4700::1111',
    '::ffff:8.8.8.8',
  ])('accepts %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });
});

describe('resolvePublic', () => {
  const resolver = fakeResolver({
    'example.com': ['93.184.215.14', '2606:2800:21f:cb07:6820:80da:af6b:8b2c'],
    'rebind.example': ['93.184.215.14', '192.168.0.10'],
    'lan.example': ['10.0.0.5'],
    'v6lan.example': ['fd00::5'],
    'mapped.example': ['::ffff:127.0.0.1'],
  });

  it('returns the addresses of a public host', async () => {
    await expect(resolvePublic('example.com', resolver)).resolves.toHaveLength(2);
  });

  it.each(['rebind.example', 'lan.example', 'v6lan.example', 'mapped.example'])(
    'refuses %s (a private record)',
    async (host) => {
      await expect(resolvePublic(host, resolver)).rejects.toBeInstanceOf(UnsafeAddressError);
    },
  );

  it('refuses local names without resolving them', async () => {
    const never: Resolver = () => Promise.reject(new Error('should not resolve'));
    for (const host of ['localhost', 'LOCALHOST.', 'pi.local', 'api.localhost', 'nas.home.arpa']) {
      await expect(resolvePublic(host, never)).rejects.toBeInstanceOf(UnsafeAddressError);
    }
  });

  it('checks IP literals directly', async () => {
    const never: Resolver = () => Promise.reject(new Error('should not resolve'));
    await expect(resolvePublic('127.0.0.1', never)).rejects.toBeInstanceOf(UnsafeAddressError);
    await expect(resolvePublic('[::1]', never)).rejects.toBeInstanceOf(UnsafeAddressError);
    await expect(resolvePublic('8.8.8.8', never)).resolves.toEqual([
      { address: '8.8.8.8', family: 4 },
    ]);
  });

  it('propagates resolution failures', async () => {
    await expect(resolvePublic('nope.example', resolver)).rejects.toThrow(/ENOTFOUND/);
  });
});

describe('guardedLookup', () => {
  const lookup = guardedLookup(
    fakeResolver({ 'dual.example': ['2606:4700::1', '1.1.1.1'], 'lan.example': ['192.168.0.2'] }),
  );
  const call = (host: string, opts: { all?: boolean; family?: number }) =>
    new Promise<{ err: Error | null; address: string | LookupAddress[]; family?: number }>(
      (resolve) => lookup(host, opts, (err, address, family) => resolve({ err, address, family })),
    );

  it('answers single and `all` lookups, honouring the family', async () => {
    expect(await call('dual.example', {})).toMatchObject({
      err: null,
      address: '2606:4700::1',
      family: 6,
    });
    expect(await call('dual.example', { family: 4 })).toMatchObject({
      address: '1.1.1.1',
      family: 4,
    });
    const all = await call('dual.example', { all: true });
    expect(all.address).toHaveLength(2);
  });

  it('fails the socket lookup for private targets', async () => {
    const res = await call('lan.example', { all: true });
    expect(res.err).toBeInstanceOf(UnsafeAddressError);
  });
});
