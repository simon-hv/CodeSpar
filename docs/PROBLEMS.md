# Problem packages

Implements SPEC §3. Schema: `packages/shared/src/problem.ts` (`ProblemManifest`); loader and
API: `apps/server/src/problems/`; validation: `pnpm validate`.

```
<slug>/
  problem.yaml        manifest (public + HIDDEN fields)
  brief.md            candidate-facing brief: context, tickets (symptoms), feature spec
  workspace/          starting code (bugs included); also the Docker build context
  Dockerfile          optional (runtime.dockerfile); else runtime.image + runtime.setup
  hidden/
    tests/            copied to workspace/<grading.hidden_tests_dest> only for grading
    solution.patch    `git apply`-able on workspace/ (a/ b/ prefixes)
    notes.md          interviewer notes
```

## Manifest additions vs. the SPEC sketch

- `grading.hidden_tests_dest` (default `tests/hidden`) and optional `grading.command`
  (default `commands.test`): where hidden tests go and how visible + hidden tests are run.
  Hidden tests must be picked up by the normal test command at that location.
- `runtime` requires exactly one of `image` / `dockerfile`; `setup` only with `image`.

## Public vs hidden

`toPublicProblem` is an explicit allow-list: `id, title, language, difficulty,
durationMinutes, companyContext?, source, commands, agent.mode, feature.summary?`.
`PublicProblem` is a strict zod object, so an extra key fails the parse instead of leaking.
`bugs`, `feature.acceptance`, `rubric`, `grading`, `runtime` and everything under `hidden/`
stay server-side. Tested in `apps/server/src/problems/routes.test.ts` (canary strings).

## Images

- The build context is **always `workspace/`** (never the problem folder), so `hidden/` can't
  end up in an image that a candidate container runs.
- Tag: `codespar-problem/<id>:<sha256(Dockerfile + workspace)[:16]>`, labelled
  `codespar.dev=1`; reused when unchanged (the session runner can call
  `buildProblemImage`).
- Generated Dockerfile for `runtime.image`: `FROM image; WORKDIR /workspace; COPY . ;
  RUN setup`.
- Sessions bind-mount the candidate workspace over `/workspace`, which hides anything the
  build put there. Install dependencies **outside** `/workspace`: system site-packages for
  Python (`pip install`), `/node_modules` for Node (Node resolves packages up the tree; add
  `/node_modules/.bin` to `PATH`). See `problems/subscription-billing-ts/Dockerfile`.

## Validation (`pnpm validate`)

1. Manifest parses; `brief.md`, `workspace/`, `hidden/solution.patch`, `hidden/notes.md`,
   non-empty `hidden/tests/` exist; the hidden tests destination is free in the workspace.
2. Image builds (or is cached).
3. Pristine copy of the workspace: `commands.test` exits non-zero with a code < 126 and, when
   the summary is parseable (vitest/jest/pytest), at least one failed test.
   Then `commands.run` (if set) on the same pristine copy: it must exit 0 (CLI demo on the
   bundled data) or still be running after 20 s (a server). A usage error or crash fails.
4. `hidden/solution.patch` applies cleanly (`git apply`, outside any repo).
5. Solved copy: `commands.test` exits 0.
6. Hidden tests copied in: `grading.command` exits 0 and runs more tests than step 5.

Test containers mirror sessions: `/workspace` bind mount of a temp copy, `--network` from the
manifest (`none` by default), 1 GB / 2 CPUs / 512 pids, `--cap-drop ALL`,
`no-new-privileges`, host uid:gid, labels `codespar.dev=1` + `codespar.validate=1`,
`--rm` plus a `docker rm -f` in `finally` (and on timeout).

## Writing a problem

- 1–2 bugs of different kinds + one feature, 45–60 min with an agent, size per SPEC §8
  (e.g. mid/60 min ≈ 450–800 LOC).
- `commands.run` works without arguments (demo on bundled data, or a server).
- Node problems ship a `package-lock.json` and install with `npm ci` (reproducible images).
- Use a fictional company name, never the real company of the offer or a competitor.
- The brief describes symptoms (failing tests, support tickets), never causes or locations.
- Hidden tests go through stable public entry points named in the brief (HTTP API, public
  functions) and accept any reasonable fix; bring their own helpers rather than importing
  candidate-editable test helpers.
- Build `solution.patch` from a throwaway git repo (`git init` on a copy of `workspace/`,
  commit, apply the fix, `git diff --cached`), then `pnpm validate`.
