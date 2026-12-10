import { describe, expect, it } from 'vitest';
import { parseTestSummary } from './validate.js';

describe('parseTestSummary', () => {
  it('reads vitest summaries (with ANSI colours)', () => {
    const out = '\u001b[2m Test Files \u001b[22m 2 failed | 2 passed (4)\n      Tests  2 failed | 17 passed (19)\n';
    expect(parseTestSummary(out)).toEqual({ failed: 2, passed: 17 });
    expect(parseTestSummary('      Tests  19 passed (19)')).toEqual({ failed: 0, passed: 19 });
  });

  it('reads jest summaries', () => {
    expect(parseTestSummary('Tests:       1 failed, 9 passed, 10 total')).toEqual({ failed: 1, passed: 9 });
  });

  it('reads pytest summaries', () => {
    expect(parseTestSummary('===== 3 failed, 27 passed in 0.11s =====')).toEqual({ failed: 3, passed: 27 });
    expect(parseTestSummary('1 failed, 2 passed, 1 error in 0.50s')).toEqual({ failed: 2, passed: 2 });
    expect(parseTestSummary('============ 30 passed in 1.02s (0:00:01) ============')).toEqual({
      failed: 0,
      passed: 30,
    });
  });

  it('returns null when it cannot tell', () => {
    expect(parseTestSummary('sh: 1: pytest: not found')).toBeNull();
  });
});
