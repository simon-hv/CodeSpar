import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { HttpError } from '../errors.ts';
import { buildRouter, type AppDeps } from './routes.ts';

const MAX_BODY_BYTES = 1_000_000;

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'body too large');
    chunks.push(buf);
  }
  if (size === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new HttpError(400, 'invalid JSON body');
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

export function createApp(deps: AppDeps): Server {
  const router = buildRouter(deps);

  return createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const match = router.match(req.method ?? 'GET', url.pathname);
    if (!match) {
      send(res, 404, { error: 'route not found' });
      return;
    }
    readJson(req)
      .then((body) =>
        match.handler({ params: match.params, query: url.searchParams, headers: req.headers, body }),
      )
      .then((result) => send(res, result.status ?? 200, result.body))
      .catch((err: unknown) => {
        if (err instanceof HttpError) {
          send(res, err.status, { error: err.message });
        } else {
          console.error(err);
          send(res, 500, { error: 'internal error' });
        }
      });
  });
}
