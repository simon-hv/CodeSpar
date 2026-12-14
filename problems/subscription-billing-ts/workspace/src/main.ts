import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { systemClock } from './domain.ts';
import { createServer } from './http.ts';
import { InMemoryStore } from './store.ts';

const fixturePath = join(import.meta.dirname, '..', 'data', 'fixtures.json');
const store = InMemoryStore.fromFixture(JSON.parse(await readFile(fixturePath, 'utf8')));
const port = Number(process.env.PORT ?? 3000);

createServer(store, systemClock).listen(port, () => {
  console.log(`Tollgate renewals listening on http://localhost:${port}`);
});
