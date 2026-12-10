import { describe, expect, it } from 'vitest';
import { ProblemManifest } from '@mock-coding/shared';
import { detectTopic } from './topic';

const manifest = ProblemManifest.parse({
  id: 'coach-fixture',
  title: 'Coach fixture',
  language: 'python',
  difficulty: 'medium',
  duration_minutes: 30,
  runtime: { image: 'python:3.13-slim' },
  commands: { test: 'pytest' },
  bugs: [
    {
      id: 'off-by-one-pagination',
      location: 'src/paginate.py (paginate)',
      symptom: 'The last page drops one entry when the list length is a multiple of the page size.',
      hints: ['first', 'second', 'third'],
    },
    {
      id: 'idempotency-race',
      location: 'src/charges.py (payInvoice)',
      symptom: 'Two concurrent requests with the same key charge the card twice.',
      hints: ['first', 'second', 'third'],
    },
    {
      id: 'fx-cache-stampede',
      location: 'src/rates.py (getRate)',
      symptom: 'Concurrent lookups miss the cache and call the vendor repeatedly.',
      hints: ['first', 'second', 'third'],
    },
    {
      id: 'add-months-overflow',
      location: 'src/dates.ts (addMonths)',
      symptom: 'Adding a month to January 31st overflows into March.',
      hints: ['first', 'second', 'third'],
    },
  ],
});

const exists = (rel: string) => rel === 'src/main.py';

describe('detectTopic', () => {
  it('matches the bug from the symptom wording', () => {
    expect(detectTopic(manifest, 'the last page drops an entry')).toEqual({
      topic: 'off-by-one-pagination',
      bugId: 'off-by-one-pagination',
    });
  });

  it('matches everyday symptom phrasing, not just hint keywords', () => {
    expect(detectTopic(manifest, 'Why does the last page drop an entry?').bugId).toBe(
      'off-by-one-pagination',
    );
    expect(detectTopic(manifest, 'why does adding a month to January 31st overflow?').bugId).toBe(
      'add-months-overflow',
    );
    expect(detectTopic(manifest, 'why does clicking twice charge twice?').bugId).toBe(
      'idempotency-race',
    );
  });

  it('matches the bug from the file name', () => {
    expect(detectTopic(manifest, 'paginate.py is wrong').bugId).toBe('off-by-one-pagination');
    expect(detectTopic(manifest, 'src/charges.py charges twice').bugId).toBe('idempotency-race');
  });

  it('matches the bug from a distinctive id token', () => {
    expect(detectTopic(manifest, 'the idempotency race charges twice').bugId).toBe(
      'idempotency-race',
    );
    expect(detectTopic(manifest, 'the fx cache stampede').bugId).toBe('fx-cache-stampede');
  });

  it('falls back to a mentioned workspace file when no bug matches', () => {
    expect(detectTopic(manifest, 'how do I fix src/main.py?', exists)).toEqual({
      topic: 'src/main.py',
    });
  });

  it('ignores mentioned files that do not exist and ambiguous questions', () => {
    expect(detectTopic(manifest, 'fix src/nope.py', exists).topic).toBe('general');
    expect(detectTopic(manifest, 'how do I add a coupon?').topic).toBe('general');
    expect(detectTopic(manifest, '').topic).toBe('general');
    expect(detectTopic(manifest, undefined).topic).toBe('general');
  });

  it('returns no bugId for a file topic', () => {
    expect(detectTopic(manifest, 'look at src/main.py', exists).bugId).toBeUndefined();
  });
});
