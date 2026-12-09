import { ProblemManifest } from '@mock-coding/shared';
import { describe, expect, it } from 'vitest';
import { forbiddenCoachText } from './hidden.js';

const manifest = ProblemManifest.parse({
  id: 'hidden-fixture',
  title: 'Hidden fixture',
  language: 'python',
  difficulty: 'medium',
  duration_minutes: 30,
  runtime: { image: 'python:3.13-slim' },
  commands: { test: 'python -m unittest discover' },
  bugs: [
    {
      id: 'off-by-one-pagination',
      location: 'src/paginate.py (paginate)',
      symptom: 'The last page drops one entry.',
      hints: [
        'Look at what happens at the boundaries of the list.',
        'The pagination tests only fail on the last page.',
        'Check the slice end index in paginate.py.',
      ],
    },
    {
      id: 'idempotency-race',
      location: 'src/charges.py (payInvoice)',
      symptom: 'Two concurrent requests charge twice.',
      hints: ['Check for concurrent duplicate charges.'],
    },
  ],
});

describe('forbiddenCoachText (hidden data never leaves the server)', () => {
  it('forbids later rungs of the target bug and every rung of the other bugs', () => {
    const { forbiddenLines, hiddenIds } = forbiddenCoachText(manifest, manifest.bugs[0], 0, '');
    expect(hiddenIds).toEqual(['off-by-one-pagination', 'idempotency-race']);
    expect(forbiddenLines).toEqual(
      expect.arrayContaining([
        'The pagination tests only fail on the last page.',
        'Check the slice end index in paginate.py.',
        'Check for concurrent duplicate charges.',
      ]),
    );
    // The authorized rung 0 must remain usable (the guard allows it).
    expect(forbiddenLines).not.toContain('Look at what happens at the boundaries of the list.');
  });

  it('allows every rung of the target bug once the candidate has reached the last one', () => {
    const target = manifest.bugs[0];
    expect(target).toBeDefined();
    if (!target) throw new Error('missing bug');
    const { forbiddenLines } = forbiddenCoachText(manifest, target, target.hints.length - 1, '');
    // Rungs 0..2 were all authorized by now; only the other bug's ladder stays hidden.
    expect(forbiddenLines).toEqual(
      expect.arrayContaining(['Check for concurrent duplicate charges.']),
    );
    expect(forbiddenLines).not.toContain('Look at what happens at the boundaries of the list.');
    expect(forbiddenLines).not.toContain('The pagination tests only fail on the last page.');
    expect(forbiddenLines).not.toContain('Check the slice end index in paginate.py.');
  });

  it('forbids interviewer-note fragments but not headings or short lines', () => {
    const { forbiddenLines } = forbiddenCoachText(
      manifest,
      manifest.bugs[0],
      0,
      '# Interviewer notes\n\nThe pagination bug is a slice end off-by-one. Good candidates reproduce first.\n\nshort',
    );
    expect(forbiddenLines).toEqual(
      expect.arrayContaining([
        'The pagination bug is a slice end off-by-one.',
        'Good candidates reproduce first.',
      ]),
    );
    expect(forbiddenLines).not.toContain('# Interviewer notes');
    expect(forbiddenLines).not.toContain('short');
  });
});
