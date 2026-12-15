import { afterEach, describe, expect, it } from 'vitest';
import {
  containerIdFromMountinfo,
  initHostPaths,
  instanceDataDir,
  runningInDocker,
  setHostMounts,
  toHostPath,
} from './hostPaths.js';

afterEach(() => setHostMounts(undefined));

describe('toHostPath', () => {
  it('is the identity outside Docker', () => {
    expect(toHostPath('/srv/codespar/data/sessions/a/workspace')).toBe(
      '/srv/codespar/data/sessions/a/workspace',
    );
  });

  it('translates through the mount that holds the path (longest destination wins)', () => {
    setHostMounts([
      { destination: '/app/data', source: '/home/me/CodeSpar/data' },
      { destination: '/app/data/claude', source: '/home/me/.claude-docker/' },
      { destination: '/var/run/docker.sock', source: '/var/run/docker.sock' },
    ]);
    expect(toHostPath('/app/data/sessions/abc/workspace')).toBe(
      '/home/me/CodeSpar/data/sessions/abc/workspace',
    );
    expect(toHostPath('/app/data')).toBe('/home/me/CodeSpar/data');
    expect(toHostPath('/app/data/claude/x')).toBe('/home/me/.claude-docker/x');
    expect(toHostPath('/app/data/tmp/../sessions/s')).toBe('/home/me/CodeSpar/data/sessions/s');
  });

  it('does not match a sibling directory sharing a prefix', () => {
    setHostMounts([{ destination: '/app/data', source: '/home/me/CodeSpar/data' }]);
    expect(() => toHostPath('/app/data2/x')).toThrow(/not on a volume shared with the Docker host/);
  });

  it('refuses a path that is on no mount instead of binding an empty host dir', () => {
    setHostMounts([{ destination: '/app/data', source: '/home/me/CodeSpar/data' }]);
    expect(() => toHostPath('/tmp/codespar-validate-x/pristine')).toThrow(/not on a volume/);
  });

  it('instanceDataDir falls back to the path itself', () => {
    setHostMounts([{ destination: '/app/data', source: '/home/me/CodeSpar/data' }]);
    expect(instanceDataDir('/app/data')).toBe('/home/me/CodeSpar/data');
    expect(instanceDataDir('/elsewhere')).toBe('/elsewhere');
  });
});

describe('container detection', () => {
  it('reads the container id from mountinfo', () => {
    const id = 'a'.repeat(64);
    const line = `612 590 259:2 /var/lib/docker/containers/${id}/hostname /etc/hostname rw,relatime - ext4 /dev/root rw`;
    expect(containerIdFromMountinfo(`1 0 0:1 / / rw\n${line}\n`)).toBe(id);
    expect(containerIdFromMountinfo('1 0 0:1 / / rw\n')).toBeUndefined();
  });

  it('only switches on with CODESPAR_IN_DOCKER=1', () => {
    expect(runningInDocker({})).toBe(false);
    expect(runningInDocker({ CODESPAR_IN_DOCKER: '1' })).toBe(true);
  });

  it('the subscription login hint names the compose command in Docker', async () => {
    const { settingsStatus } = await import('./settings.js');
    const settings = { provider: 'claude-subscription' } as Parameters<typeof settingsStatus>[0];
    const cli = { installed: true, loggedIn: false };
    const prev = process.env.CODESPAR_IN_DOCKER;
    try {
      process.env.CODESPAR_IN_DOCKER = '1';
      expect(settingsStatus(settings, cli).reason).toContain(
        'docker compose exec codespar claude auth login',
      );
      delete process.env.CODESPAR_IN_DOCKER;
      expect(settingsStatus(settings, cli).reason).toContain('`claude login`');
    } finally {
      if (prev === undefined) delete process.env.CODESPAR_IN_DOCKER;
      else process.env.CODESPAR_IN_DOCKER = prev;
    }
  });

  it('initHostPaths is a no-op outside Docker', async () => {
    const prev = process.env.CODESPAR_IN_DOCKER;
    delete process.env.CODESPAR_IN_DOCKER;
    try {
      expect(await initHostPaths()).toBeUndefined();
      expect(toHostPath('/x/y')).toBe('/x/y');
    } finally {
      if (prev !== undefined) process.env.CODESPAR_IN_DOCKER = prev;
    }
  });
});
