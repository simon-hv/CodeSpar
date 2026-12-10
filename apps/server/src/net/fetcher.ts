import { impitTransport, nodeTransport, type HopResponse, type Transport } from './transports.js';
import { resolvePublic, systemResolver, UnsafeAddressError, type Resolver } from './ssrf.js';

export { UnsafeAddressError } from './ssrf.js';
export type { Transport } from './transports.js';

/**
 * Outbound page fetcher for user-given URLs (job offers, company sites). Used by the problem
 * generator; reusable by anything that fetches arbitrary public web pages.
 *
 * - transports tried in order, default: impersonated Safari (impit `ios18`) → plain Node;
 *   the next one is tried when a transport errors, is blocked or gets a non-2xx status
 * - http(s) only, manual redirects (each hop re-validated), redirect limit
 * - SSRF guard: every hop is checked up front and every socket dials only vetted public IPs
 * - per-attempt timeout, decoded-size cap (body truncated, `truncated: true`)
 */

export interface FetchPageOptions {
  signal?: AbortSignal;
  /** Per transport attempt (all redirect hops included). */
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** Extra request headers (e.g. `accept`). */
  headers?: Record<string, string>;
  transports?: Transport[];
  resolver?: Resolver;
}

export interface FetchedPage {
  /** Requested URL. */
  url: string;
  /** After redirects. */
  finalUrl: string;
  status: number;
  contentType: string;
  body: string;
  truncated: boolean;
  /** Transport that succeeded (`impit-ios18`, `node`). */
  transport: string;
}

export interface FetchAttempt {
  transport: string;
  outcome: 'blocked' | 'http-error' | 'error';
  detail: string;
}

/** Base class: `message` is safe to show to the user. */
export class FetchPageError extends Error {
  constructor(
    message: string,
    readonly attempts: FetchAttempt[] = [],
  ) {
    super(message);
  }
}

class TooManyRedirectsError extends FetchPageError {}

/** Every transport was refused by bot protection (403/429/challenge page). */
export class BlockedError extends FetchPageError {
  readonly code = 'BLOCKED';
}

export const DEFAULT_TIMEOUT_MS = 20_000;
export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_MAX_REDIRECTS = 5;
const DEFAULT_HEADERS = { 'accept-language': 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7' };

let defaultTransports: Transport[] | undefined;
export function defaultFetchTransports(): Transport[] {
  defaultTransports ??= [impitTransport('ios18'), nodeTransport()];
  return defaultTransports;
}

/** Validates a user-given URL (scheme, no credentials). */
export function parsePublicUrl(raw: string | URL): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchPageError(`invalid URL: ${String(raw).slice(0, 200)}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new FetchPageError(`only http(s) URLs can be fetched (got ${url.protocol})`);
  }
  if (url.username || url.password) throw new FetchPageError('URLs with credentials are refused');
  url.hash = '';
  return url;
}

const CHALLENGE_TITLE =
  /<title[^>]*>\s*(just a moment|attention required|access denied|authenticating|security check|robot check|are you a robot|human verification|pardon our interruption|verify you are human)/i;
const CHALLENGE_MARKERS = [
  'cf_chl_opt', // Cloudflare managed challenge
  'cf-chl-widget',
  'captcha-delivery.com', // DataDome
  'px-captcha', // PerimeterX / HUMAN
  '/_Incapsula_Resource', // Imperva
  'errors.edgesuite.net', // Akamai denial
  'awswaf', // AWS WAF challenge
];

/** Bot-protection verdict for a response, or null when it looks like a real page. */
export function detectBlock(status: number, body: string): string | null {
  if (status === 401 || status === 403 || status === 429) return `HTTP ${status}`;
  // Challenge pages are small; big real pages may mention "captcha" in scripts.
  if (body.length > 300_000) return null;
  const head = body.slice(0, 100_000);
  if (CHALLENGE_TITLE.test(head)) return `challenge page (HTTP ${status})`;
  const marker = CHALLENGE_MARKERS.find((m) => head.includes(m));
  if (marker) return `challenge page (${marker})`;
  if (status === 202 && body.length < 10_000) return 'HTTP 202 placeholder (JS challenge)';
  return null;
}

function decode(body: Buffer, contentType: string): string {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}

function setCookies(headers: Headers): string[] {
  const all = headers.getSetCookie?.() ?? [];
  if (all.length) return all;
  const one = headers.get('set-cookie');
  return one ? [one] : [];
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
}

/** One transport, following redirects manually (re-validating each hop). */
async function fetchWith(
  transport: Transport,
  start: URL,
  opts: Required<Pick<FetchPageOptions, 'maxBytes' | 'maxRedirects' | 'timeoutMs'>> & {
    signal?: AbortSignal;
    headers: Record<string, string>;
    resolver: Resolver;
  },
): Promise<{ res: HopResponse; url: URL }> {
  const timeout = AbortSignal.timeout(opts.timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  // Minimal per-attempt jar: some sites set a cookie on the redirect that the target needs.
  const jar = new Map<string, Map<string, string>>();
  let url = start;
  for (let hop = 0; ; hop++) {
    await resolvePublic(url.hostname, opts.resolver);
    signal.throwIfAborted();
    const cookies = jar.get(url.hostname);
    const headers = { ...opts.headers };
    if (cookies?.size) {
      headers.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    }
    const res = await transport.request({ url, headers, signal, maxBytes: opts.maxBytes });
    for (const c of setCookies(res.headers)) {
      const m = /^\s*([^=;\s]+)=([^;]*)/.exec(c);
      if (!m) continue;
      const hostJar = jar.get(url.hostname) ?? new Map<string, string>();
      hostJar.set(m[1]!, m[2]!);
      jar.set(url.hostname, hostJar);
    }
    const location = res.headers.get('location');
    if (res.status < 300 || res.status >= 400 || !location) return { res, url };
    if (hop >= opts.maxRedirects) {
      throw new TooManyRedirectsError(`too many redirects (more than ${opts.maxRedirects})`);
    }
    url = parsePublicUrl(new URL(location, url));
  }
}

/**
 * Fetches a public web page. Throws `UnsafeAddressError` (private/loopback target),
 * `BlockedError` (bot protection on every transport) or `FetchPageError` (HTTP error, network
 * failure, timeout); the messages are user-presentable.
 */
export async function fetchPage(
  rawUrl: string | URL,
  options: FetchPageOptions = {},
): Promise<FetchedPage> {
  const start = parsePublicUrl(rawUrl);
  const resolver = options.resolver ?? systemResolver;
  const transports = options.transports ?? defaultFetchTransports();
  const opts = {
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES,
    maxRedirects: options.maxRedirects ?? DEFAULT_MAX_REDIRECTS,
    signal: options.signal,
    headers: { ...DEFAULT_HEADERS, ...options.headers },
    resolver,
  };
  const attempts: FetchAttempt[] = [];
  let lastStatus: number | undefined;

  for (const transport of transports) {
    options.signal?.throwIfAborted();
    try {
      const { res, url } = await fetchWith(transport, start, opts);
      const contentType = res.headers.get('content-type') ?? '';
      const body = decode(res.body, contentType);
      const blocked = detectBlock(res.status, body);
      if (blocked) {
        attempts.push({ transport: transport.name, outcome: 'blocked', detail: blocked });
        continue;
      }
      if (res.status < 200 || res.status >= 300) {
        lastStatus = res.status;
        attempts.push({
          transport: transport.name,
          outcome: 'http-error',
          detail: `HTTP ${res.status}`,
        });
        continue;
      }
      return {
        url: start.href,
        finalUrl: url.href,
        status: res.status,
        contentType,
        body,
        truncated: res.truncated,
        transport: transport.name,
      };
    } catch (err) {
      // SSRF refusals and caller cancellation are final; anything else tries the next transport.
      if (err instanceof UnsafeAddressError) throw err;
      if (options.signal?.aborted) throw err;
      if (err instanceof TooManyRedirectsError) throw err;
      attempts.push({
        transport: transport.name,
        outcome: 'error',
        detail: isAbort(err)
          ? `timed out after ${opts.timeoutMs / 1000}s`
          : err instanceof Error
            ? err.message
            : String(err),
      });
    }
  }

  const host = start.hostname;
  const blocked = attempts.find((a) => a.outcome === 'blocked');
  if (blocked) {
    throw new BlockedError(`${host} blocked automated access (${blocked.detail})`, attempts);
  }
  if (lastStatus !== undefined) {
    throw new FetchPageError(`${host} returned HTTP ${lastStatus}`, attempts);
  }
  const last = attempts.at(-1);
  throw new FetchPageError(
    `could not fetch ${host}${last ? `: ${last.detail.slice(0, 200)}` : ''}`,
    attempts,
  );
}
