/**
 * Host allow-list shared by the Vite dev server (`server.allowedHosts`) and the API's Origin
 * check. Loopback is always allowed; anything else must be listed explicitly in
 * `CODESPAR_ALLOWED_HOSTS` (comma-separated hostnames, e.g. `codespar.example.com,192.168.1.50`).
 * Matching is exact on the hostname: no wildcards, no subdomain or suffix matching.
 */
export const ALLOWED_HOSTS_ENV = 'CODESPAR_ALLOWED_HOSTS';

export const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'] as const;

// WHATWG URL exists in Node and browsers; this package compiles without DOM/Node typings.
interface ParsedUrl {
  protocol: string;
  hostname: string;
  username: string;
  password: string;
  pathname: string;
  search: string;
  hash: string;
}
const URL = (globalThis as unknown as { URL: new (input: string) => ParsedUrl }).URL;

/**
 * Normalises one configured entry to a bare lowercase hostname. Accepts `host`, `host:port`,
 * `[ipv6]`, a bare IPv6 address or a full origin (`https://host:8443`). Returns `null` for
 * empty or invalid entries and for wildcards (`*`, `.example.com`), which the exact-match check
 * does not support.
 */
export function normalizeAllowedHost(entry: string): string | null {
  const raw = entry.trim().toLowerCase();
  if (!raw || raw.includes('*') || raw.startsWith('.')) return null;
  // Bare IPv6 address (several colons, no brackets): URL needs brackets.
  const candidate = /^[0-9a-f:]+$/.test(raw) && raw.split(':').length > 2 ? `[${raw}]` : raw;
  try {
    const url = new URL(candidate.includes('://') ? candidate : `http://${candidate}`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      return null;
    }
    return url.hostname || null;
  } catch {
    return null;
  }
}

/** Parses `CODESPAR_ALLOWED_HOSTS`: the extra (non-loopback) hostnames, deduplicated. */
export function parseAllowedHosts(value: string | undefined): string[] {
  const hosts = new Set<string>();
  for (const entry of (value ?? '').split(',')) {
    const host = normalizeAllowedHost(entry);
    if (host && !(LOOPBACK_HOSTS as readonly string[]).includes(host)) hosts.add(host);
  }
  return [...hosts];
}

/** Loopback plus the configured hosts. */
export function allowedHosts(value: string | undefined): string[] {
  return [...LOOPBACK_HOSTS, ...parseAllowedHosts(value)];
}
