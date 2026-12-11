/**
 * Docker integration test for `generateLockfile` (needs network to resolve npm packages). Opt in
 * with `pnpm test:docker` (DOCKER_TESTS=1). Skipped when Docker is unreachable.
 */
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { dockerAvailable } from '../problems/docker.js';
import { generateLockfile } from './lockfile.js';
import { TEMPLATES } from './templates.js';

const enabled = process.env.DOCKER_TESTS === '1' && (await dockerAvailable());

describe.skipIf(!enabled)('generateLockfile (docker)', () => {
  it('resolves the TypeScript template manifest into an npm lockfile', async () => {
    const ts = TEMPLATES.typescript!;
    const fixed = ts.workspaceFiles('lock-check-ts', 'app');
    const lock = JSON.parse(await generateLockfile(ts, fixed)) as {
      name: string;
      lockfileVersion: number;
      packages: Record<string, { version?: string }>;
    };
    expect(lock.name).toBe('lock-check-ts');
    expect(lock.lockfileVersion).toBeGreaterThanOrEqual(3);
    for (const dep of ['vitest', 'typescript', '@types/node'])
      expect(lock.packages[`node_modules/${dep}`]?.version).toMatch(/^\d+\.\d+\.\d+/);
    const left = execFileSync('docker', ['ps', '-aq', '--filter', 'label=codespar.lockfile=1'])
      .toString()
      .trim();
    expect(left).toBe('');
  }, 300_000);
});
