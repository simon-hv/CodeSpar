// Grading helper (copied to tests/hidden/ only at grading time).
import type { AddressInfo } from 'node:net';
import { ManualClock } from '../../src/clock.ts';
import { createApp } from '../../src/http/server.ts';
import { sequentialIds } from '../../src/ids.ts';
import { FakeGateway } from '../../src/payments/gateway.ts';
import { InMemoryStore } from '../../src/store.ts';

export async function gradingDeps(start = new Date('2024-03-10T09:00:00Z')) {
  const store = new InMemoryStore();
  await store.saveCustomer({ id: 'cus_fr', name: 'Acme SAS', email: 'a@acme.test', country: 'FR' });
  await store.saveCustomer({ id: 'cus_de', name: 'Globex', email: 'g@globex.test', country: 'DE' });
  await store.saveCustomer({ id: 'cus_us', name: 'Initech', email: 'i@initech.test', country: 'US' });
  return { store, clock: new ManualClock(start), gateway: new FakeGateway(3), ids: sequentialIds() };
}

export async function gradingServer(start?: Date) {
  const deps = await gradingDeps(start);
  const server = createApp(deps);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: (await res.json()) as any };
  };
  return { ...deps, call, close: () => new Promise<void>((r) => server.close(() => r())) };
}
