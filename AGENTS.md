# CodeSpar — agent instructions

Instructions for coding agents (and humans) working on this repository.

CodeSpar is a web app to practise AI-assisted live-coding interviews. **Read `docs/SPEC.md`
first**: it is the source of truth for layout, stack, problem format, runner, agent, coach and
generator. `docs/PROBLEMS.md` documents the problem package format. If your task contradicts
the spec, follow the task, update the spec in the same change, and say so in your summary.

## Stack & commands
- pnpm monorepo: `apps/web` (Vite + React), `apps/server` (Fastify), `packages/shared` (zod
  schemas and types shared by both).
- `pnpm install`, `pnpm typecheck`, `pnpm lint`, `pnpm test` (root scripts run all packages).
  `pnpm test:docker` runs the Docker integration tests (needs a Docker daemon; slow).
- Dev: `pnpm dev` (web :31411, server :31412). If those ports are taken (for example by
  another checkout of the repo), pick others: `WEB_PORT=31421 SERVER_PORT=31422 pnpm dev`.
  Stop every server you start.

## Hard rules
- **Hidden problem data never reaches the browser or the candidate's agent**: `hidden/`,
  `bugs`, `feature.acceptance`, `rubric`, the solution. Only the `PublicProblem` projection is
  served. Add a test when you touch that boundary.
- **Don't spoil the problems.** Don't open files under `problems/*/hidden/` or
  `data/problems/` unless your task is about problems, validation or generation, and never
  paste bug lists or solutions into summaries, commit messages or issues.
- Docker: label everything you create `codespar.dev=1` (sessions also get
  `codespar.session=<id>`) and remove the containers you started before finishing. Use
  official `node`/`python` base images: jemalloc-based images crash on 16 KB-page arm64
  kernels (for example Raspberry Pi 5). Images must work on arm64 and x86_64.
- Secrets: never commit API keys, `data/` (it holds `data/settings.json`, mode 600, and user
  sessions) or dotenv files. Never read, print or copy dotenv files. API keys stay server-side:
  never send them to the browser, logs or error messages.
- No new network exposure by default: servers bind to `127.0.0.1`; there is no
  authentication. Extra hosts go through `CODESPAR_ALLOWED_HOSTS` (SPEC §9).
- Don't run production builds (`vite build`, big Docker builds) unless the task is about the
  build: they are slow on small hosts and not needed to verify a change.

## Verify before you finish
- `pnpm typecheck`, `pnpm lint` and `pnpm test` must pass. If a suite can't run in your
  environment, say which and why.
- UI changes: run the dev server and check the page in a real browser at a desktop viewport
  (≥ 1280 px, the app has no mobile layout); check the console for errors.
- Docker-dependent code: run `pnpm test:docker` and check no container you started is left
  (`docker ps -a --filter label=codespar.dev=1`).
- Keep `docs/SPEC.md` in sync with behaviour changes.
- Summarise what changed, which checks you ran (with results), what you tested in the
  browser, and any risky points.
