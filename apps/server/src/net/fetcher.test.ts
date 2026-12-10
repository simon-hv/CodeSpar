import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FetchPageError } from './fetcher.js';
import { BlockedError, detectBlock, fetchPage } from './fetcher.js';
import { startGuardProxy, type GuardProxy } from './guardProxy.js';
import { UnsafeAddressError, type Resolver } from './ssrf.js';
import { impitTransport, nodeTransport, type HopRequest, type Transport } from './transports.js';

const PUBLIC: Resolver = async () => [{ address: '93.184.215.14', family: 4 }];
const resolverFor =
  (table: Record<string, string>): Resolver =>
  async (host) => [{ address: table[host] ?? '93.184.215.14', family: 4 }];

type Handler = (req: HopRequest) => {
  status?: number;
  headers?: Headers;
  body?: string | Buffer;
  truncated?: boolean;
};

function mockTransport(name: string, handler: Handler) {
  const calls: HopRequest[] = [];
  const transport: Transport = {
    name,
    async request(req) {
      calls.push(req);
      const r = handler(req);
      const body = Buffer.isBuffer(r.body) ? r.body : Buffer.from(r.body ?? '');
      return {
        status: r.status ?? 200,
        headers: r.headers ?? new Headers({ 'content-type': 'text/html; charset=utf-8' }),
        body: body.subarray(0, req.maxBytes),
        truncated: r.truncated ?? body.length > req.maxBytes,
      };
    },
  };
  return { transport, calls };
}

const PAGE = '<html><head><title>Job</title></head><body>offer</body></html>';
const CF_CHALLENGE =
  '<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';

describe('fetchPage (mocked transports)', () => {
  it('returns the first transport result when it is a real page', async () => {
    const a = mockTransport('impersonated', () => ({ body: PAGE }));
    const b = mockTransport('plain', () => ({ body: 'unused' }));
    const page = await fetchPage('https://jobs.example/1', {
      transports: [a.transport, b.transport],
      resolver: PUBLIC,
    });
    expect(page).toMatchObject({ status: 200, body: PAGE, transport: 'impersonated' });
    expect(b.calls).toHaveLength(0);
    expect(a.calls[0]!.headers['accept-language']).toMatch(/^fr-FR/);
  });

  it('falls back to the next transport when blocked, erroring or non-2xx', async () => {
    for (const first of [
      () => ({ status: 403, body: 'denied' }),
      () => ({ status: 200, body: CF_CHALLENGE }),
      () => {
        throw new Error('native module failed to load');
      },
      () => ({ status: 404, body: 'nope' }),
    ] satisfies Handler[]) {
      const a = mockTransport('impersonated', first);
      const b = mockTransport('plain', () => ({ body: PAGE }));
      const page = await fetchPage('https://jobs.example/1', {
        transports: [a.transport, b.transport],
        resolver: PUBLIC,
      });
      expect(page.transport).toBe('plain');
    }
  });

  it('throws BlockedError with every attempt when all transports are blocked', async () => {
    const a = mockTransport('impersonated', () => ({ status: 200, body: CF_CHALLENGE }));
    const b = mockTransport('plain', () => ({ status: 429, body: '' }));
    const err = await fetchPage('https://jobs.example/1', {
      transports: [a.transport, b.transport],
      resolver: PUBLIC,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BlockedError);
    expect((err as BlockedError).message).toBe(
      'jobs.example blocked automated access (challenge page (HTTP 200))',
    );
    expect((err as BlockedError).attempts.map((x) => x.outcome)).toEqual(['blocked', 'blocked']);
  });

  it('reports the HTTP status when nothing was blocked', async () => {
    const a = mockTransport('a', () => ({ status: 404, body: 'gone' }));
    await expect(
      fetchPage('https://jobs.example/1', { transports: [a.transport], resolver: PUBLIC }),
    ).rejects.toThrow('jobs.example returned HTTP 404');
  });

  it('follows redirects, re-resolving each hop and carrying cookies', async () => {
    const a = mockTransport('a', (req) => {
      if (req.url.pathname === '/start') {
        return {
          status: 302,
          headers: new Headers({
            location: '/m/job?id=1',
            'set-cookie': 'sid=abc; Path=/; HttpOnly',
          }),
        };
      }
      return { body: PAGE };
    });
    const page = await fetchPage('https://jobs.example/start#frag', {
      transports: [a.transport],
      resolver: PUBLIC,
    });
    expect(page.finalUrl).toBe('https://jobs.example/m/job?id=1');
    expect(page.url).toBe('https://jobs.example/start');
    expect(a.calls[1]!.headers.cookie).toBe('sid=abc');
  });

  it('refuses a redirect to a private address (no request is made to it)', async () => {
    const a = mockTransport('a', (req) =>
      req.url.hostname === 'jobs.example'
        ? { status: 301, headers: new Headers({ location: 'http://admin.example/' }) }
        : { body: 'internal!' },
    );
    const b = mockTransport('b', () => ({ body: 'internal!' }));
    await expect(
      fetchPage('https://jobs.example/', {
        transports: [a.transport, b.transport],
        resolver: resolverFor({ 'admin.example': '192.168.1.1' }),
      }),
    ).rejects.toBeInstanceOf(UnsafeAddressError);
    expect(a.calls.map((c) => c.url.hostname)).toEqual(['jobs.example']);
    expect(b.calls).toHaveLength(0);
  });

  it('refuses redirects to other schemes and stops at the redirect limit', async () => {
    const toFile = mockTransport('a', () => ({
      status: 302,
      headers: new Headers({ location: 'file:///etc/passwd' }),
    }));
    await expect(
      fetchPage('https://jobs.example/', { transports: [toFile.transport], resolver: PUBLIC }),
    ).rejects.toThrow(/only http\(s\)/);

    const loop = mockTransport('a', (req) => ({
      status: 302,
      headers: new Headers({ location: `/r${Number(req.url.pathname.slice(2) || 0) + 1}` }),
    }));
    const fallback = mockTransport('b', () => ({ body: PAGE }));
    await expect(
      fetchPage('https://jobs.example/', {
        transports: [loop.transport, fallback.transport],
        resolver: PUBLIC,
        maxRedirects: 3,
      }),
    ).rejects.toThrow('too many redirects (more than 3)');
    expect(loop.calls).toHaveLength(4);
    expect(fallback.calls).toHaveLength(0);
  });

  it('refuses non-http(s) URLs, credentials and private targets up front', async () => {
    const a = mockTransport('a', () => ({ body: PAGE }));
    const opts = { transports: [a.transport], resolver: PUBLIC };
    await expect(fetchPage('file:///etc/passwd', opts)).rejects.toThrow(/only http\(s\)/);
    await expect(fetchPage('ftp://jobs.example/', opts)).rejects.toThrow(/only http\(s\)/);
    await expect(fetchPage('https://user:pw@jobs.example/', opts)).rejects.toThrow(/credentials/);
    await expect(fetchPage('not a url', opts)).rejects.toThrow(/invalid URL/);
    for (const url of [
      'http://127.0.0.1:31412/api/problems',
      'http://localhost/',
      'http://[::1]/',
      'http://192.168.1.23/',
      'http://100.124.102.44/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::ffff:127.0.0.1]/',
      'http://2130706433/', // 127.0.0.1 as an integer (WHATWG normalises it)
      'http://0x7f.1/',
    ]) {
      await expect(fetchPage(url, opts), url).rejects.toBeInstanceOf(UnsafeAddressError);
    }
    expect(a.calls).toHaveLength(0);
  });

  it('times out a hanging transport and tries the next one', async () => {
    const hang: Transport = {
      name: 'hang',
      request: ({ signal }) =>
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    };
    const b = mockTransport('plain', () => ({ body: PAGE }));
    const page = await fetchPage('https://jobs.example/', {
      transports: [hang, b.transport],
      resolver: PUBLIC,
      timeoutMs: 50,
    });
    expect(page.transport).toBe('plain');

    const err = (await fetchPage('https://jobs.example/', {
      transports: [hang],
      resolver: PUBLIC,
      timeoutMs: 50,
    }).catch((e: unknown) => e)) as FetchPageError;
    expect(err.message).toBe('could not fetch jobs.example: timed out after 0.05s');
  });

  it('stops on caller cancellation without trying other transports', async () => {
    const ctrl = new AbortController();
    const a = mockTransport('a', () => {
      ctrl.abort();
      throw new DOMException('aborted', 'AbortError');
    });
    const b = mockTransport('b', () => ({ body: PAGE }));
    await expect(
      fetchPage('https://jobs.example/', {
        transports: [a.transport, b.transport],
        resolver: PUBLIC,
        signal: ctrl.signal,
      }),
    ).rejects.toThrow();
    expect(b.calls).toHaveLength(0);
  });

  it('passes the size cap to the transport and reports truncation', async () => {
    const a = mockTransport('a', () => ({ body: 'x'.repeat(1000) }));
    const page = await fetchPage('https://jobs.example/', {
      transports: [a.transport],
      resolver: PUBLIC,
      maxBytes: 100,
    });
    expect(page.body).toHaveLength(100);
    expect(page.truncated).toBe(true);
  });

  it('decodes the declared charset', async () => {
    const a = mockTransport('a', () => ({
      headers: new Headers({ 'content-type': 'text/html; charset=iso-8859-1' }),
      body: Buffer.from([0x44, 0xe9, 0x76]),
    }));
    const page = await fetchPage('https://jobs.example/', {
      transports: [a.transport],
      resolver: PUBLIC,
    });
    expect(page.body).toBe('Dév');
  });
});

describe('detectBlock', () => {
  it.each([
    [403, 'Forbidden'],
    [401, ''],
    [429, ''],
    [200, CF_CHALLENGE],
    [403, '<html><script src="https://ct.captcha-delivery.com/c.js"></script></html>'],
    [202, '<html><script>window.awsWafCookieDomainList = [];</script></html>'],
    [200, '<title>Authenticating...</title>'],
  ])('flags HTTP %i challenge', (status, body) => {
    expect(detectBlock(status, body)).not.toBeNull();
  });

  it('does not flag real pages, even big ones mentioning captcha', () => {
    expect(detectBlock(200, PAGE)).toBeNull();
    expect(detectBlock(404, PAGE)).toBeNull();
    expect(
      detectBlock(200, `<title>Job</title>${'x'.repeat(400_000)}captcha-delivery.com`),
    ).toBeNull();
  });
});

describe('real transports refuse loopback targets', () => {
  let server: Server;
  let port: number;
  let hits = 0;
  let proxy: GuardProxy;

  beforeAll(async () => {
    server = createServer((_req, res) => {
      hits++;
      res.end('secret');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
    proxy = await startGuardProxy();
  });
  afterAll(async () => {
    await proxy.close();
    await new Promise((r) => server.close(r));
  });

  it('node transport: the socket lookup refuses localhost', async () => {
    await expect(
      nodeTransport().request({
        url: new URL(`http://localhost:${port}/`),
        headers: {},
        signal: AbortSignal.timeout(5000),
        maxBytes: 1000,
      }),
    ).rejects.toBeInstanceOf(UnsafeAddressError);
    expect(hits).toBe(0);
  });

  it('fetchPage with the default transports refuses localhost', async () => {
    await expect(fetchPage(`http://localhost:${port}/`)).rejects.toBeInstanceOf(UnsafeAddressError);
    expect(hits).toBe(0);
  });

  it('impit transport: the guard proxy refuses to tunnel to loopback', async () => {
    const t = impitTransport('ios18', { proxy });
    await expect(
      t.request({
        url: new URL(`https://localhost:${port}/`),
        headers: {},
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1000,
      }),
    ).rejects.toThrow();
    expect(hits).toBe(0);
  });

  const rawProxy = (request: string) =>
    new Promise<string>((resolve, reject) => {
      const u = new URL(proxy.url);
      const s = connect(Number(u.port), '127.0.0.1', () => s.write(request));
      let out = '';
      s.on('data', (d) => (out += d.toString()));
      s.on('end', () => resolve(out));
      s.on('error', reject);
    });
  const auth = () => {
    const u = new URL(proxy.url);
    return `Proxy-Authorization: Basic ${Buffer.from(`${u.username}:${u.password}`).toString('base64')}\r\n`;
  };

  it('guard proxy: requires its credential, only tunnels, refuses private targets', async () => {
    expect(await rawProxy(`CONNECT example.com:443 HTTP/1.1\r\n\r\n`)).toMatch(/^HTTP\/1.1 407/);
    expect(
      await rawProxy(
        `CONNECT example.com:443 HTTP/1.1\r\nProxy-Authorization: Basic Z3VhcmQ6eA==\r\n\r\n`,
      ),
    ).toMatch(/^HTTP\/1.1 407/);
    expect(await rawProxy(`GET http://example.com/ HTTP/1.1\r\n${auth()}\r\n`)).toMatch(
      /^HTTP\/1.1 405/,
    );
    for (const target of [
      `127.0.0.1:${port}`,
      `localhost:${port}`,
      `[::1]:${port}`,
      '10.0.0.1:443',
    ]) {
      expect(await rawProxy(`CONNECT ${target} HTTP/1.1\r\n${auth()}\r\n`), target).toMatch(
        /^HTTP\/1.1 403/,
      );
    }
    expect(hits).toBe(0);
  });
});
