import { systemClock } from './clock.ts';
import { createApp } from './http/server.ts';
import { sequentialIds } from './ids.ts';
import { FakeGateway } from './payments/gateway.ts';
import { InMemoryStore } from './store.ts';

const store = new InMemoryStore();
await store.saveCustomer({ id: 'cus_acme', name: 'Acme SAS', email: 'billing@acme.test', country: 'FR' });
await store.saveCustomer({ id: 'cus_globex', name: 'Globex GmbH', email: 'ap@globex.test', country: 'DE' });
await store.saveCustomer({ id: 'cus_initech', name: 'Initech Inc', email: 'ar@initech.test', country: 'US' });

const port = Number(process.env.PORT ?? 3000);
const app = createApp({ store, gateway: new FakeGateway(), clock: systemClock, ids: sequentialIds() });
app.listen(port, () => {
  console.log(`billing service listening on http://localhost:${port}`);
  console.log('demo customers: cus_acme (FR), cus_globex (DE), cus_initech (US)');
});
