import type { GeneratorLanguage } from '@codespar/shared';

/**
 * Fixed runtime scaffolding per language. The model writes source + tests only; build files,
 * Dockerfile and commands come from here so every generated package builds the same way as the
 * seeds (deps outside /workspace, offline sessions, arm64 official images).
 */
export interface LanguageTemplate {
  language: GeneratorLanguage;
  /** Files written into workspace/ (overwrite anything the model emits at these paths). */
  workspaceFiles(slug: string, packageName: string): Record<string, string>;
  /** Problem-level Dockerfile (build context = workspace/), or null to use runtime.image. */
  dockerfile: string | null;
  runtime: { image?: string; dockerfile?: string; setup?: string; network: 'none' };
  commands(packageName: string): { test: string; run?: string };
  /** Where hidden tests are copied for grading (relative to the workspace). */
  hiddenTestsDest: string;
  /** Model-facing conventions, pasted into prompts. */
  conventions(packageName: string): string;
  /** Source/test file extensions counted as LOC. */
  codeExtensions: string[];
  /**
   * Lockfile generated from the fixed manifest in a throwaway container with network (the
   * session and validation containers are offline), so the image build installs exactly the
   * same versions every time (`npm ci`).
   */
  lockfile?: { file: string; image: string; command: string };
}

const TS_DOCKERFILE = `# Build context: workspace/ (never the problem folder, so hidden/ can't leak into the image).
FROM node:24-bookworm-slim

# Dependencies live in /node_modules, outside /workspace: the session bind-mounts the
# candidate's workspace over /workspace, and Node resolves packages up the directory tree.
WORKDIR /
# package-lock.json is generated with the package (reproducible installs).
COPY package.json package-lock.json /
RUN npm ci --no-audit --no-fund && npm cache clean --force
ENV PATH=/node_modules/.bin:$PATH \\
    NPM_CONFIG_UPDATE_NOTIFIER=false

WORKDIR /workspace
`;

const typescript: LanguageTemplate = {
  language: 'typescript',
  workspaceFiles: (slug) => ({
    'package.json': `${JSON.stringify(
      {
        name: slug,
        version: '1.0.0',
        private: true,
        type: 'module',
        engines: { node: '>=24' },
        scripts: {
          start: 'node src/main.ts',
          test: 'vitest run',
          'test:watch': 'vitest',
          typecheck: 'tsc --noEmit',
        },
        devDependencies: {
          '@types/node': '^26.6.11',
          typescript: '^7.0.2',
          vitest: '^5.1.2',
        },
      },
      null,
      2,
    )}\n`,
    'tsconfig.json': `${JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2023',
          lib: ['ES2023'],
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          types: ['node'],
          strict: true,
          noUncheckedIndexedAccess: true,
          allowImportingTsExtensions: true,
          erasableSyntaxOnly: true,
          verbatimModuleSyntax: true,
          noEmit: true,
          skipLibCheck: true,
        },
        include: ['src', 'tests', 'vitest.config.ts'],
      },
      null,
      2,
    )}\n`,
    'vitest.config.ts': `import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
`,
    '.gitignore': 'node_modules/\ncoverage/\n',
  }),
  dockerfile: TS_DOCKERFILE,
  runtime: { dockerfile: 'Dockerfile', network: 'none' },
  commands: () => ({ test: 'npm test', run: 'npm start' }),
  hiddenTestsDest: 'tests/hidden',
  conventions: () => `TypeScript on Node 24 (runs .ts natively via type stripping, no build step).
- Fixed files you must NOT write: package.json, tsconfig.json, vitest.config.ts, .gitignore.
- Dependencies: none at runtime. Only node: built-ins (node:http, node:crypto, node:events,
  timers/promises…). Tests use vitest (import { describe, it, expect, vi } from 'vitest').
- tsconfig: strict, NodeNext, erasableSyntaxOnly (NO enums, namespaces, parameter properties),
  verbatimModuleSyntax (use \`import type\` for types), relative imports WITH the .ts extension
  (e.g. import { x } from './money.ts').
- Layout: source under src/ (entry point src/main.ts for \`npm start\`), visible tests under
  tests/*.test.ts.
- \`npm start\` (= node src/main.ts, NO arguments) is the session's Run button: it must either
  run a short demo on the bundled sample data, print a readable result and exit 0, or start
  the HTTP server (127.0.0.1) and keep running. Never exit with a usage error when called
  without arguments (subcommands/options are fine, with a no-argument default).
- Hidden tests go to tests/hidden/*.test.ts and import source with
  '../../src/....ts'.
- \`npm test\` runs \`vitest run\` (tests/**/*.test.ts). No network: tests must not open
  outbound connections (an HTTP server on 127.0.0.1 with port 0 is fine).`,
  codeExtensions: ['.ts', '.js', '.mjs'],
  lockfile: {
    file: 'package-lock.json',
    image: 'node:24-bookworm-slim',
    command: 'npm install --package-lock-only --ignore-scripts --no-audit --no-fund',
  },
};

const python: LanguageTemplate = {
  language: 'python',
  workspaceFiles: (slug, pkg) => ({
    'pyproject.toml': `[project]
name = "${slug}"
version = "1.0.0"
requires-python = ">=3.12"

[tool.pytest.ini_options]
testpaths = ["tests"]
pythonpath = ["."]
addopts = "-ra"
`,
    'requirements.txt': 'pytest==8.3.5\n',
    '.gitignore': `__pycache__/\n.pytest_cache/\n*.egg-info/\n.venv/\n`,
    [`${pkg}/__init__.py`]: '',
  }),
  dockerfile: null,
  runtime: {
    image: 'python:3.13-slim',
    setup: 'pip install --no-cache-dir --root-user-action=ignore -r requirements.txt',
    network: 'none',
  },
  commands: (pkg) => ({ test: 'pytest', run: `python -m ${pkg}` }),
  hiddenTestsDest: 'tests/hidden',
  conventions: (
    pkg,
  ) => `Python 3.13, standard library only (dataclasses, decimal, datetime, asyncio,
json, http.server…). Tests use pytest only (no plugins: no pytest-asyncio — drive async code with
asyncio.run inside the test).
- Fixed files you must NOT write: pyproject.toml, requirements.txt, .gitignore.
- Package: ${pkg}/ (write ${pkg}/__init__.py yourself if it should export things; it may stay
  empty) with ${pkg}/__main__.py for \`python -m ${pkg}\`.
- \`python -m ${pkg}\` (NO arguments) is the session's Run button: it must either run a short
  demo on the bundled sample data (path resolved relative to the package, not the cwd), print
  a readable result and exit 0, or start the HTTP server (127.0.0.1) and keep running. Never
  exit with a usage error when called without arguments (argparse subcommands are fine, with
  a no-argument default).
- Visible tests: tests/test_*.py (optional tests/conftest.py). Hidden tests go to
  tests/hidden/test_hidden_*.py (unique basenames, no __init__.py, no conftest.py there; they
  must not import visible test helpers) and import from ${pkg}.
- \`pytest\` runs from the workspace root with pythonpath=".". No network.`,
  codeExtensions: ['.py'],
};

export const TEMPLATES: Record<GeneratorLanguage, LanguageTemplate> = { typescript, python };

/** Paths the model may not write (template-owned), per language. */
export function templatePaths(t: LanguageTemplate, slug: string, pkg: string): Set<string> {
  const owned = new Set(Object.keys(t.workspaceFiles(slug, pkg)));
  if (t.lockfile) owned.add(t.lockfile.file);
  // The package __init__ is a default the model may override.
  owned.delete(`${pkg}/__init__.py`);
  return owned;
}
