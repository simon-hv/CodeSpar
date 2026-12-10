import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, connect, type Server, type Socket } from 'node:net';
import { guardedLookup, type Resolver, systemResolver } from './ssrf.js';

/**
 * Loopback CONNECT proxy that the impersonating client (impit, native code with its own DNS)
 * is pointed at, so every outbound connection goes through `guardedLookup`: the address that
 * passed the SSRF check is the address that is dialled. TLS stays end-to-end between impit
 * and the site, so the browser fingerprint is untouched.
 *
 * Only `CONNECT host:port` is served (https targets); anything else gets 405. A random
 * per-process credential keeps other local processes from using it as an open proxy.
 */
export interface GuardProxy {
  /** `http://user:token@127.0.0.1:<port>` */
  url: string;
  close(): Promise<void>;
}

const MAX_HEADER_BYTES = 8 * 1024;

export async function startGuardProxy(resolver: Resolver = systemResolver): Promise<GuardProxy> {
  const user = 'guard';
  const token = randomBytes(18).toString('base64url');
  const expected = Buffer.from(`Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`);
  const lookup = guardedLookup(resolver);
  const sockets = new Set<Socket>();

  const server: Server = createServer((client) => {
    // impit keeps idle pooled tunnels open: never let them hold the process (e.g. the CLI)
    // alive. In-flight requests keep it alive through impit's own pending native promise.
    client.unref();
    sockets.add(client);
    client.on('close', () => sockets.delete(client));
    client.on('error', () => client.destroy());
    client.setTimeout(30_000, () => client.destroy());
    let head = Buffer.alloc(0);

    const reply = (status: string) => {
      client.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };

    const onData = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end === -1) {
        if (head.length > MAX_HEADER_BYTES) reply('431 Request Header Fields Too Large');
        return;
      }
      client.off('data', onData);
      client.pause();
      const lines = head.subarray(0, end).toString('latin1').split('\r\n');
      const rest = head.subarray(end + 4);
      const [method, target] = (lines[0] ?? '').split(' ');
      const auth = lines
        .slice(1)
        .find((l) => /^proxy-authorization:/i.test(l))
        ?.replace(/^proxy-authorization:\s*/i, '');
      const given = Buffer.from(auth ?? '');
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
        reply('407 Proxy Authentication Required');
        return;
      }
      if (method !== 'CONNECT' || !target) {
        reply('405 Method Not Allowed');
        return;
      }
      const m = /^(\[[0-9a-f:.]+\]|[^:[\]\s]+):(\d{1,5})$/i.exec(target);
      const port = Number(m?.[2]);
      if (!m || !port || port > 65535) {
        reply('400 Bad Request');
        return;
      }
      const host = m[1]!.replace(/^\[|\]$/g, '');
      // IP literals skip `lookup` in net.connect: resolve explicitly through the guard.
      lookup(host, { all: false }, (err, address, family) => {
        if (err) {
          reply('403 Forbidden');
          return;
        }
        const upstream = connect({ host: address as string, port, family });
        upstream.unref();
        sockets.add(upstream);
        upstream.on('close', () => sockets.delete(upstream));
        upstream.setTimeout(30_000, () => upstream.destroy());
        let connected = false;
        upstream.once('connect', () => {
          connected = true;
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (rest.length) upstream.write(rest);
          upstream.pipe(client);
          client.pipe(upstream);
          client.resume();
        });
        upstream.on('error', () => {
          if (!connected) reply('502 Bad Gateway');
          else client.destroy();
        });
        client.on('close', () => upstream.destroy());
      });
    };
    client.on('data', onData);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  server.unref();
  const { port } = server.address() as { port: number };
  return {
    url: `http://${user}:${token}@127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}
