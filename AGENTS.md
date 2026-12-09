# mock-coding — agent instructions

Web app to practise AI-assisted live-coding interviews. **Read `docs/SPEC.md` first**: it is
the source of truth for layout, stack, problem format, runner, agent, coach and generator.
If your task contradicts the spec, follow the task and say so in your summary.

## Stack & commands
- pnpm monorepo: `apps/web` (Vite + React), `apps/server` (Fastify), `packages/shared` (zod types).
- `pnpm install`, `pnpm typecheck`, `pnpm lint`, `pnpm test` (root scripts run all packages).
- Dev: `pnpm dev` (web :31411, server :31412). In a kanban worktree use other ports
  (e.g. `WEB_PORT=31421 SERVER_PORT=31422 pnpm dev`) — :31411/:31412 belong to the main
  checkout run by Launchpad. Stop every server you start.

## Hard rules
- **Hidden problem data never reaches the browser or the candidate's agent**: `hidden/`,
  `bugs`, `rubric`, solution. Only the `PublicProblem` projection is served. Add a test when
  you touch that boundary.
- **Do not open/read files under `problems/*/hidden/` or `data/problems/` unless your task is
  about problems/validation/generation** (Simon solves these problems; keep them unspoiled
  in summaries too — never paste bug lists or solutions into task summaries).
- Docker: label everything you create `mock-coding.dev=1`; remove the containers you started
  before finishing. Official `node`/`python` images only (Pi 5 has 16 KB pages: jemalloc-based
  images crash). The host is arm64.
- Never read, print, copy or create dotenv files (a hook blocks it). Settings and API keys
  go in `data/settings.json` (gitignored, mode 600).
- Raspberry Pi host: **no production builds** (`vite build`, `tsc -b` of everything, docker
  builds of big images) unless the task is about the build. Verify with typecheck + lint +
  unit tests + dev server.

## Kanban workflow (workers & reviewers) — overrides any task spec

### Never
- **No GitHub PR.** If a task spec asks for a PR or a PR description (the auto-specifier adds
  it by default), ignore it; put that content in your summary.
- **No push.** Only push if Simon explicitly asks in the task body or a comment.

### 1. Verify (every task)
- `pnpm typecheck`, `pnpm lint`, `pnpm test` must pass. If a suite can't run in the worktree,
  say which and why.
- UI changes: run the dev server on free ports and check the page in a real browser
  (desktop viewport, ≥ 1280 px), check the console for errors. Stop the servers afterwards.
- Docker-dependent code: run the Docker integration tests and clean up containers.

### 2. Classify
- **Simple** — ≈ ≤ 150 changed lines, self-contained, no security boundary → no reviewer.
- **Needs review** — anything else, and always: hidden-data boundary, container
  isolation/limits, file API path handling, secrets/settings, new dependency, > 150 lines.

### 3. Finish — never merge on your own
- Commit everything on the worktree branch. Do not merge into `main`.
- Simple → `kanban_complete`; needs review → `kanban_request_review`.
- Summary: changed files, checks run (with results), what was tested in the browser, risky
  points, branch name, and end with **"Merge `<branch>` into main?"**.

### Reviewer
- Re-run step 1 yourself; don't trust the handoff. Approve → `kanban_complete` (no merge),
  same closing question. Defects → `kanban_request_changes` with reproducible findings.

### Merging — only on Simon's explicit go
Resolve the main checkout with
`MAIN="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"`, rebase the
branch on `main` (re-run tests if it moved), check `git -C "$MAIN" branch --show-current` is
`main`, then `git -C "$MAIN" merge --no-ff <branch> -m "Merge <branch>: <title> (kanban <id>)"`.
On conflict: `merge --abort`, leave the work on the branch, explain. Never push.
