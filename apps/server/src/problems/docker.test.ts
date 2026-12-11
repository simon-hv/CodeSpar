import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeSessionFixture } from '../sessions/testFixtures.js';
import { GIT_INSTALL_STEP, problemDockerfile, problemImageTag } from './docker.js';
import { loadProblems, type LoadedProblem } from './loader.js';

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'mock-coding-dockerfile-'));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

async function load(slug: string): Promise<LoadedProblem> {
  const { problems } = await loadProblems([{ dir: path.join(tmp, 'problems'), source: 'seed' }]);
  return problems.get(slug)!;
}

describe('problem Dockerfile', () => {
  it('installs git (small, cached before the workspace COPY) for runtime.image problems', async () => {
    await writeSessionFixture(path.join(tmp, 'problems'), 'img');
    const lines = (await problemDockerfile(await load('img'))).trim().split('\n');
    expect(lines[0]).toBe('FROM python:3.13-slim');
    expect(lines[1]).toBe(GIT_INSTALL_STEP);
    expect(lines.indexOf(GIT_INSTALL_STEP)).toBeLessThan(lines.indexOf('COPY . /workspace'));
    expect(GIT_INSTALL_STEP).toContain('--no-install-recommends');
    expect(GIT_INSTALL_STEP).toContain('rm -rf /var/lib/apt/lists/*');
    expect(GIT_INSTALL_STEP).toContain('apk add --no-cache git');
  });

  it('appends the git step to a custom Dockerfile and changes the cached image tag', async () => {
    const dir = await writeSessionFixture(path.join(tmp, 'problems'), 'custom');
    const custom = 'FROM node:24-bookworm-slim\nUSER node\nWORKDIR /workspace\n';
    await writeFile(path.join(dir, 'Dockerfile'), custom);
    const yaml = path.join(dir, 'problem.yaml');
    await writeFile(
      yaml,
      (await readFile(yaml, 'utf8')).replace(
        'image: python:3.13-slim',
        'dockerfile: Dockerfile',
      ),
    );
    const problem = await load('custom');
    const dockerfile = await problemDockerfile(problem);
    expect(dockerfile.startsWith(custom.trimEnd())).toBe(true);
    expect(dockerfile.trimEnd().endsWith(`USER root\n${GIT_INSTALL_STEP}`)).toBe(true);
    // The tag hashes the generated Dockerfile (git step included): images built before it get
    // a different tag, so they are rebuilt instead of reused.
    const tag = await problemImageTag(problem);
    await writeFile(path.join(dir, 'Dockerfile'), `${custom}# touched\n`);
    expect(await problemImageTag(problem)).not.toBe(tag);
  });
});
