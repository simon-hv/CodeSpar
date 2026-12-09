import type { AddressInfo } from 'node:net';
import { ManualClock } from '../src/clock.ts';
import type { Customer } from '../src/domain.ts';
import { createApp } from '../src/http/server.ts';
import { sequentialIds } from '../src/ids.ts';
import { FakeGateway } from '../src/payments/gateway.ts';
import { InMemoryStore } from '../src/store.ts';

export const customers: Customer[] = [
  { id: 'cus_fr', name: 'Acme SAS', email: 'billing@acme.test', country: 'FR' },
  { id: 'cus_de', name: 'Globex GmbH', email: 'ap@globex.test', country: 'DE' },
  { id: 'cus_us', name: 'Initech Inc', email: 'ar@initech.test', country: 'US' },
];

export async function setup(start = new Date('2024-03-10T09:00:00Z')) {
  const store = new InMemoryStore();
  for (const c of customers) await store.saveCustomer(c);
  const clock = new ManualClock(start);
  const gateway = new FakeGateway(1);
  const ids = sequentialIds();
  return { store, clock, gateway, ids };
}

export interface ApiResponse {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

export async function startServer(start?: Date) {
  const deps = await setup(start);
  const server = createApp(deps);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  async function call(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<ApiResponse> {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  }

  return {
    ...deps,
    call,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
