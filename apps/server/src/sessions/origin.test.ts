import { afterEach, describe, expect, it, vi } from 'vitest';
import { allowedOriginHosts, isAllowedOrigin } from './origin.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('allowedOriginHosts', () => {
  it('is loopback only by default', () => {
    vi.stubEnv('CODESPAR_ALLOWED_HOSTS', undefined);
    expect(allowedOriginHosts()).toEqual(['localhost', '127.0.0.1', '[::1]']);
  });

  it('adds the hosts from CODESPAR_ALLOWED_HOSTS', () => {
    vi.stubEnv('CODESPAR_ALLOWED_HOSTS', 'codespar.example.com, 192.168.0.10');
    expect(allowedOriginHosts()).toEqual([
      'localhost',
      '127.0.0.1',
      '[::1]',
      'codespar.example.com',
      '192.168.0.10',
    ]);
  });
});

describe('isAllowedOrigin', () => {
  const hosts = allowedOriginHosts('codespar.example.com');

  it('accepts loopback and configured hosts on any port or http(s) scheme', () => {
    for (const origin of [
      'http://localhost:31411',
      'http://127.0.0.1:5173',
      'http://[::1]:31411',
      'https://codespar.example.com',
      'http://CODESPAR.example.com:8080',
    ]) {
      expect(isAllowedOrigin(origin, hosts), origin).toBe(true);
    }
  });

  it('rejects everything else, with exact hostname matching (no suffix/prefix tricks)', () => {
    for (const origin of [
      'https://evil.example',
      'https://codespar.example.com.evil.example',
      'https://evilcodespar.example.com',
      'https://sub.codespar.example.com',
      'https://localhost.evil.example',
      'http://192.168.0.10:31411', // not configured here
      'file://codespar.example.com',
      'null',
      '',
    ]) {
      expect(isAllowedOrigin(origin, hosts), origin).toBe(false);
    }
  });

  it('rejects non-loopback LAN origins unless configured', () => {
    expect(isAllowedOrigin('http://192.168.0.10:31411', allowedOriginHosts(''))).toBe(false);
    expect(isAllowedOrigin('http://192.168.0.10:31411', allowedOriginHosts('192.168.0.10'))).toBe(
      true,
    );
  });

  it('allows requests without an Origin header (CLI tools, server-to-server)', () => {
    expect(isAllowedOrigin(undefined, hosts)).toBe(true);
  });
});
