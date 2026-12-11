import { describe, expect, it } from 'vitest';
import {
  LOOPBACK_HOSTS,
  allowedHosts,
  normalizeAllowedHost,
  parseAllowedHosts,
} from './allowedHosts.js';

describe('parseAllowedHosts (CODESPAR_ALLOWED_HOSTS)', () => {
  it('defaults to no extra host (loopback only)', () => {
    expect(parseAllowedHosts(undefined)).toEqual([]);
    expect(parseAllowedHosts('')).toEqual([]);
    expect(parseAllowedHosts(' , ,')).toEqual([]);
    expect(allowedHosts(undefined)).toEqual([...LOOPBACK_HOSTS]);
  });

  it('splits on commas, trims, lowercases and dedupes', () => {
    expect(parseAllowedHosts(' CodeSpar.Example.com ,192.168.0.10,codespar.example.com')).toEqual([
      'codespar.example.com',
      '192.168.0.10',
    ]);
  });

  it('accepts host:port, full origins and IPv6 forms, keeping only the hostname', () => {
    expect(
      parseAllowedHosts(
        'codespar.example.com:8443,https://lan.example/,http://10.0.0.5:31411,fd00::5,[fd00::6]',
      ),
    ).toEqual(['codespar.example.com', 'lan.example', '10.0.0.5', '[fd00::5]', '[fd00::6]']);
  });

  it('drops wildcards, paths, credentials, other schemes and garbage', () => {
    for (const bad of [
      '*',
      '*.example.com',
      '.example.com',
      'example.com/path',
      'https://user:pw@example.com',
      'ftp://example.com',
      'example.com?x=1',
      'not a host',
    ]) {
      expect(normalizeAllowedHost(bad), bad).toBeNull();
    }
    expect(parseAllowedHosts('*,.example.com,good.example')).toEqual(['good.example']);
  });

  it('does not duplicate loopback hosts', () => {
    expect(parseAllowedHosts('localhost,127.0.0.1,::1')).toEqual([]);
    expect(allowedHosts('localhost,lan.example')).toEqual([...LOOPBACK_HOSTS, 'lan.example']);
  });
});
