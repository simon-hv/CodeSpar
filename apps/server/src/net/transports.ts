import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import zlib from 'node:zlib';
import type * as ImpitTypes from 'impit';
import { startGuardProxy, type GuardProxy } from './guardProxy.js';
import { guardedLookup, type Resolver, systemResolver } from './ssrf.js';

/** One HTTP hop (no redirect following: the fetcher handles redirects and re-checks them). */
export interface HopRequest {
  url: URL;
  headers: Record<string, string>;
  signal: AbortSignal;
  /** Stop reading (and mark `truncated`) past this many decoded bytes. */
  maxBytes: number;
}

export interface HopResponse {
  status: number;
  headers: Headers;
  body: Buffer;
  truncated: boolean;
}

export interface Transport {
  /** For logs and `FetchedPage.transport`. */
  readonly name: string;
  request(req: HopRequest): Promise<HopResponse>;
}

/** Desktop Safari headers for the plain transport (impit sends its own impersonated set). */
export const SAFARI_HEADERS: Record<string, string> = {
  'user-agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15',
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
};

async function readCapped(
  stream: AsyncIterable<Uint8Array>,
  maxBytes: number,
  stop: () => void,
): Promise<{ body: Buffer; truncated: boolean }> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buf = Buffer.from(chunk);
    if (size + buf.length > maxBytes) {
      chunks.push(buf.subarray(0, maxBytes - size));
      stop();
      return { body: Buffer.concat(chunks), truncated: true };
    }
    chunks.push(buf);
    size += buf.length;
  }
  return { body: Buffer.concat(chunks), truncated: false };
}

function toHeaders(raw: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) headers.append(name, v);
  }
  return headers;
}

/**
 * Plain Node http(s) client. The socket's DNS lookup is `guardedLookup`, so it can only
 * connect to public addresses. Decompresses gzip/deflate/br itself.
 */
export function nodeTransport(resolver: Resolver = systemResolver): Transport {
  const lookup = guardedLookup(resolver);
  return {
    name: 'node',
    request: ({ url, headers, signal, maxBytes }) =>
      new Promise<HopResponse>((resolve, reject) => {
        const client = url.protocol === 'https:' ? https : http;
        const req = client.request(
          url,
          {
            method: 'GET',
            headers: { ...SAFARI_HEADERS, 'accept-encoding': 'gzip, deflate, br', ...headers },
            lookup: lookup as never,
            signal,
            agent: false,
          },
          (res) => {
            const encoding = String(res.headers['content-encoding'] ?? '').toLowerCase();
            const decoded: Readable =
              encoding === 'gzip' || encoding === 'x-gzip'
                ? res.pipe(zlib.createGunzip())
                : encoding === 'deflate'
                  ? res.pipe(zlib.createInflate())
                  : encoding === 'br'
                    ? res.pipe(zlib.createBrotliDecompress())
                    : res;
            decoded.on('error', reject);
            readCapped(decoded, maxBytes, () => res.destroy()).then(
              ({ body, truncated }) =>
                resolve({
                  status: res.statusCode ?? 0,
                  headers: toHeaders(res.headers),
                  body,
                  truncated,
                }),
              reject,
            );
          },
        );
        req.on('error', reject);
        req.end();
      }),
  };
}

type ImpitModule = typeof ImpitTypes;
let sharedProxy: Promise<GuardProxy> | undefined;

/** One guard proxy per process, started on first use (unref'd: never keeps Node alive). */
function getSharedProxy(): Promise<GuardProxy> {
  sharedProxy ??= startGuardProxy();
  sharedProxy.catch(() => {
    sharedProxy = undefined;
  });
  return sharedProxy;
}

/**
 * Browser-impersonating client (impit: Rust, real browser TLS + HTTP/2 fingerprints). Default
 * profile `ios18` = Safari, which got through job boards where Chrome/Firefox profiles and
 * plain Node were refused. All its connections go through the loopback guard proxy (SSRF
 * check on the dialled IP). Plain-http hops use the node transport (the proxy only tunnels).
 */
export function impitTransport(
  browser: 'ios18' | 'chrome' | 'firefox' = 'ios18',
  opts: { proxy?: GuardProxy; resolver?: Resolver } = {},
): Transport {
  const plain = nodeTransport(opts.resolver);
  let client: InstanceType<ImpitModule['Impit']> | undefined;
  return {
    name: `impit-${browser}`,
    async request(req) {
      if (req.url.protocol !== 'https:') return plain.request(req);
      if (!client) {
        // Native module loaded lazily: if it fails to load, the fetcher falls back to `node`.
        const { Impit } = (await import('impit')) as ImpitModule;
        const proxy = opts.proxy ?? (await getSharedProxy());
        client = new Impit({ browser, proxyUrl: proxy.url, followRedirects: false });
      }
      const res = await client.fetch(req.url.href, {
        headers: req.headers,
        signal: req.signal,
        redirect: 'manual',
      });
      const stream = Readable.fromWeb(res.body as unknown as WebReadableStream<Uint8Array>);
      const { body, truncated } = await readCapped(stream, req.maxBytes, () => stream.destroy());
      return { status: res.status, headers: res.headers, body, truncated };
    },
  };
}
