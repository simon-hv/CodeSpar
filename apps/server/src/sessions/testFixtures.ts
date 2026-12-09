/** Test helpers (not used at runtime). */
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Duplex } from 'node:stream';
import type { ContainerBackend } from './backend.js';

/** Every hidden value carries this marker: if it ever shows up somewhere public, we leak. */
export const CANARY = 'CANARY_HIDDEN_9c1e';

export async function writeSessionFixture(
  root: string,
  slug: string,
  opts: { image?: string; test?: string; run?: string } = {},
): Promise<string> {
  const dir = path.join(root, slug);
  await mkdir(path.join(dir, 'workspace', 'src'), { recursive: true });
  await mkdir(path.join(dir, 'workspace', 'tests'), { recursive: true });
  await mkdir(path.join(dir, 'hidden', 'tests'), { recursive: true });
  await writeFile(
    path.join(dir, 'problem.yaml'),
    `
id: ${slug}
title: Session fixture
language: python
difficulty: easy
duration_minutes: 30
runtime:
  image: ${opts.image ?? 'python:3.13-slim'}
commands:
  test: ${JSON.stringify(opts.test ?? 'python -m unittest discover -s tests -v')}
  run: ${JSON.stringify(opts.run ?? 'python -m src.main')}
bugs:
  - id: ${CANARY}-bug
    location: src/${CANARY}.py
    symptom: "${CANARY} symptom"
    hints: ["${CANARY} hint"]
feature:
  summary: Public feature summary
  acceptance: ["${CANARY} acceptance"]
rubric:
  agent_usage: 0.3
`,
  );
  await writeFile(path.join(dir, 'brief.md'), '# Brief\n');
  await writeFile(path.join(dir, 'workspace', 'src', '__init__.py'), '');
  await writeFile(
    path.join(dir, 'workspace', 'src', 'calc.py'),
    'def add(a, b):\n    return a - b\n',
  );
  await writeFile(path.join(dir, 'workspace', 'src', 'main.py'), 'print("hello from run")\n');
  await writeFile(path.join(dir, 'workspace', 'tests', '__init__.py'), '');
  await writeFile(
    path.join(dir, 'workspace', 'tests', 'test_calc.py'),
    'import unittest\nfrom src.calc import add\n\nclass T(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n',
  );
  // A symlink planted in the problem workspace must not be copied into the session.
  await symlink(path.join(dir, 'hidden', 'notes.md'), path.join(dir, 'workspace', 'notes-link.md'));
  await writeFile(path.join(dir, 'hidden', 'notes.md'), `${CANARY} notes`);
  await writeFile(path.join(dir, 'hidden', 'solution.patch'), `${CANARY} patch`);
  await writeFile(path.join(dir, 'hidden', 'tests', 'test_hidden.py'), `# ${CANARY}`);
  return dir;
}

/** In-memory backend: no Docker. Terminal = fake bash that echoes and emits prompt markers. */
export function fakeBackend(): ContainerBackend & { started: string[]; removed: string[] } {
  const started: string[] = [];
  const removed: string[] = [];
  return {
    started,
    removed,
    buildImage: async (p) => `fake/${p.manifest.id}:test`,
    start: async (o) => {
      started.push(o.sessionId);
      return `fake-${o.sessionId}`;
    },
    remove: async (id) => {
      removed.push(id);
    },
    isRunning: async () => true,
    listSessionContainers: async () => [],
    execStream: async (_c, _cmd, env, onOutput) => {
      const cmd = env.find((e) => e.startsWith('MC_CMD='))?.slice(7) ?? '';
      onOutput(`running ${cmd}\n`);
      onOutput('done\n');
      return { done: Promise.resolve(cmd.includes('test') ? 1 : 0) };
    },
    execTty: async () => {
      let hist = 1;
      const mark = (exit: number, line: string) =>
        `\x1b]6973;${exit};${hist};${Buffer.from(line).toString('base64')}\x07$ `;
      let line = '';
      const stream = new Duplex({
        read() {},
        write(chunk: Buffer, _enc, cb) {
          for (const ch of chunk.toString()) {
            if (ch === '\r') {
              this.push(`\r\n${line} output\r\n`);
              hist++;
              this.push(mark(line === 'false' ? 1 : 0, line));
              line = '';
            } else {
              line += ch;
              this.push(ch);
            }
          }
          cb();
        },
        final(cb) {
          this.push(null);
          cb();
        },
      });
      setImmediate(() => stream.push(mark(0, '')));
      return { stream, resize: async () => undefined, exitCode: async () => 0 };
    },
    killRun: async () => undefined,
  };
}
