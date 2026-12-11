import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { BillingError } from './domain.ts';
import type { Clock } from './domain.ts';
import { RenewalService } from './renewals.ts';
import type { InMemoryStore } from './store.ts';

const STATUS_BY_CODE = { not_found: 404, invalid: 400, ineligible: 422 } as const;

function send(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (raw.trim() === '') return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new BillingError('invalid', 'Request body must be valid JSON');
  }
}

export function createServer(store: InMemoryStore, clock: Clock): Server {
  const renewals = new RenewalService(store, clock);

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET';
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');

    if (pathname === '/renewals/run') {
      if (method !== 'POST') return send(res, 405, { error: 'method_not_allowed', message: 'Use POST' });
      const invoices = await renewals.renewDue();
      return send(res, 200, { runOn: clock.today(), renewed: invoices.length, invoices });
    }

    const match = /^\/subscriptions\/([^/]+)(?:\/(invoices|coupon))?$/.exec(pathname);
    if (!match) return send(res, 404, { error: 'not_found', message: `No route for ${method} ${pathname}` });
    const id = decodeURIComponent(match[1] ?? '');
    const action = match[2] ?? '';
    const allowed = action === 'coupon' ? 'POST' : 'GET';
    if (method !== allowed) return send(res, 405, { error: 'method_not_allowed', message: `Use ${allowed}` });

    if (action === 'coupon') {
      const body = await readJson(req);
      const couponId = typeof body === 'object' && body !== null ? (body as { couponId?: unknown }).couponId : undefined;
      if (typeof couponId !== 'string' || couponId === '') throw new BillingError('invalid', 'couponId is required');
      return send(res, 200, store.redeemCoupon(id, couponId, clock.today()));
    }

    const subscription = store.getSubscription(id);
    if (!subscription) throw new BillingError('not_found', `Subscription ${id} not found`);
    if (action === 'invoices') return send(res, 200, { subscriptionId: id, invoices: store.listInvoices(id) });
    return send(res, 200, subscription);
  }

  return createHttpServer((req, res) => {
    route(req, res).catch((error: unknown) => {
      if (error instanceof BillingError) {
        return send(res, STATUS_BY_CODE[error.code], { error: error.code, message: error.message });
      }
      console.error(error);
      send(res, 500, { error: 'internal', message: 'Internal server error' });
    });
  });
}
