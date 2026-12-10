import { describe, expect, it } from 'vitest';
import { HealthResponse } from './health.js';

describe('HealthResponse', () => {
  it('accepts a valid payload', () => {
    expect(HealthResponse.parse({ status: 'ok', version: '0.0.0', uptimeSeconds: 1.5 })).toEqual({
      status: 'ok',
      version: '0.0.0',
      uptimeSeconds: 1.5,
    });
  });

  it('rejects an unknown status', () => {
    expect(
      HealthResponse.safeParse({ status: 'down', version: '0', uptimeSeconds: 0 }).success,
    ).toBe(false);
  });
});
