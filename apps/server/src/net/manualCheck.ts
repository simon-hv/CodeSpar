/**
 * Manual check against real URLs (network): `pnpm --filter @mock-coding/server exec tsx
 * src/net/manualCheck.ts <url>...`. Prints transport, status, extracted offer length.
 */
import { loadOffer } from '../generator/offer.js';
import { fetchPage, FetchPageError } from './fetcher.js';
import { nodeTransport } from './transports.js';

for (const url of process.argv.slice(2)) {
  const t = Date.now();
  try {
    const plain = await fetchPage(url, { transports: [nodeTransport()] }).then(
      (p) => `ok ${p.status}`,
      (e: Error) => `fail: ${e.message}`,
    );
    const text = await loadOffer({ url });
    console.log(
      `✔ ${url}\n  plain-only: ${plain}\n  offer: ${text.length} chars in ${Date.now() - t} ms`,
    );
    console.log(`  ${text.slice(0, 160).replace(/\n/g, ' ⏎ ')}`);
  } catch (err) {
    const attempts = err instanceof FetchPageError ? JSON.stringify(err.attempts) : '';
    const cause = (err as { cause?: unknown }).cause;
    const causeAttempts = cause instanceof FetchPageError ? JSON.stringify(cause.attempts) : '';
    console.log(`✘ ${url}\n  ${(err as Error).message} ${attempts}${causeAttempts}`);
  }
}
