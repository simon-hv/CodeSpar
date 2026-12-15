# CodeSpar — spec v1

A web app to practise **AI-assisted live-coding interviews**: a small project with planted
bugs plus a small feature to add, solved in an IDE-like UI with an AI agent, while a hidden
**coach** (LLM-as-judge) watches the session, gives hints on demand (never the solution) and
writes a graded debrief at the end. Problems are reusable packages in any language, and can be
generated from a job offer.

Single user, self-hosted: runs on the user's machine or a small home server (arm64 and x86_64;
it is developed on a Raspberry Pi 5, 8 GB, 16 KB page kernel). Localhost only by default; it
can be exposed on a LAN/VPN or behind a reverse proxy by listing the hostname in
`CODESPAR_ALLOWED_HOSTS` (§9). No authentication.

## 1. Layout

```
┌───────────────────────────────────────────────────────────────────────┐
│ Top bar: problem title · timer (45/60 min) · Brief · Coach · End      │
├──────────┬─────────────────────────────────────┬──────────────────────┤
│ File     │ Editor (Monaco, tabs, save)         │ Agent panel          │
│ tree /   │                                     │ (chat, streaming,    │
│ Search   │                                     │  tool calls, diffs   │
│          ├─────────────────────────────────────┤  to accept/reject)   │
│          │ Bottom: Terminal (xterm) · Run/Test │                      │
│          │ buttons · Brief tab · Coach tab     │                      │
└──────────┴─────────────────────────────────────┴──────────────────────┘
```

All panes resizable (react-resizable-panels). Desktop only (it is an IDE); no mobile layout.
Buttons stay on one line, and a button whose label changes while it works ("Save" → "Saving…",
"Start session" → "Starting…") keeps the width of its longest label (`StableLabel`), so nothing
around it moves.

## 2. Stack

- pnpm monorepo, TypeScript strict everywhere.
  - `apps/web` — Vite + React, Monaco (`@monaco-editor/react`), xterm.js, TanStack Query,
    Tailwind. Vite dev server proxies `/api` and `/ws` to the server (one origin).
  - `apps/server` — Fastify + `@fastify/websocket`, `dockerode`, zod.
  - `packages/shared` — zod schemas + types shared by web and server (problem manifest,
    session events, API payloads).
- Tests: vitest (unit), plus server integration tests that hit a real Docker daemon
  (tagged, skippable when Docker is absent).
- Ports: web `31411`, server `31412` (`WEB_PORT`, `SERVER_PORT`). Both bind to `127.0.0.1` by
  default (`WEB_HOST`, `SERVER_HOST`); the server stays on loopback behind the Vite proxy.
- Data dir: `data/` at repo root (gitignored except `data/.gitkeep`) — `data/sessions/<id>/`,
  `data/problems/` (generated problems), `data/settings.json` (mode 600).
- Run: from source (`pnpm dev`) or in Docker (`docker compose up`, §4 "Running in Docker").

## 3. Problem package

A problem is a folder. Seed problems live in `problems/<slug>/` (committed); generated ones in
`data/problems/<slug>/` (gitignored so the user does not spoil them by browsing the repo).

```
<slug>/
  problem.yaml        manifest (schema in packages/shared)
  brief.md            what the candidate sees: context, numbered tasks with "Done when",
                      constraints, how to test (no bug list!) — generated layout in §8
  workspace/          starting code given to the candidate (bugs included)
  Dockerfile          optional; else `runtime.image` is used
  hidden/
    tests/            extra tests copied into the container only for grading
    solution.patch    reference fix (bugs + feature), applies on workspace/
    notes.md          interviewer notes: intent, traps, what good looks like
```

`problem.yaml` (sketch):

```yaml
id: payments-ledger-ts
title: Ledger reconciliation service
language: typescript
difficulty: medium          # easy | medium | hard
duration_minutes: 50
company_context: "Fintech, B2B payments"   # optional, filled by the generator
runtime:
  image: node:22-bookworm-slim   # or `dockerfile: Dockerfile`
  setup: pnpm install --frozen-lockfile    # run at image build, NOT in the session
  network: none                            # session containers are offline by default
commands:                    # buttons in the bottom bar
  test: pnpm test
  run: pnpm start
agent:
  mode: edit                 # maximum agent mode (§6): edit = candidate may use Ask or Agent
                             # chat = Ask only (some interviews forbid editing agents)
bugs:                        # HIDDEN — never sent to the browser nor to the candidate's agent
  - id: off-by-one-pagination
    location: src/ledger/paginate.ts
    symptom: "last page drops one entry"
    hints:                   # escalating ladder, coach picks the level
      - "Look at what happens at boundaries of the list."
      - "The pagination tests only fail on the last page."
      - "Check the slice end index in paginate.ts."
feature:
  summary: "Add currency conversion to the report endpoint"
  acceptance: ["..."]
rubric:                      # optional overrides of the default rubric weights
  agent_usage: 0.3
```

Rules:
- Everything under `hidden/` and the `bugs`, `feature.acceptance` (beyond the brief),
  `rubric` fields stays server-side. The API exposes a `PublicProblem` projection only.
- A problem is **valid** only if, in Docker: the visible tests run; at least one fails on the
  pristine workspace; `commands.run` (when set) exits 0 or is still running after 20 s (a
  server) on the pristine workspace; after `solution.patch` all visible + hidden tests pass. A
  `validate` CLI checks this (also used by the generator).
- Target: 1–2 bugs of different kinds (logic, async/race, data/edge case, wrong assumption
  about an API; research doc §5: AI rounds plant one, never more than two) + one feature,
  solvable in 45–60 min by a senior with an agent; codebase small enough to get oriented in ~5 minutes (size scaled by seniority × duration, see §8 "Size
  target", e.g. mid/60 min ≈ 8–12 source + test files, 450–800 LOC), realistic (not a toy kata).

## 4. Session runner (Docker)

- `POST /api/sessions {problemId}` → copies `workspace/` into `data/sessions/<id>/workspace`,
  builds (cached) the problem image, starts one container: workspace bind-mounted at
  `/workspace`, `--network none` (unless the manifest says otherwise), memory/CPU/pids limits,
  non-root user, label `codespar.session=<id>`. Hidden files are never mounted. Orphan reaping
  also removes containers with the pre-rename labels `mock-coding.session`/`mock-coding.instance`.
- Git baseline: every problem image gets git at build time (`GIT_INSTALL_STEP` in
  `problems/docker.ts`: apt `--no-install-recommends` + lists cleaned, or `apk --no-cache`; put
  before the workspace `COPY`, appended after `USER root` to a custom Dockerfile). The step is
  part of the hashed Dockerfile, so images cached before it get a new tag and are rebuilt. Right
  after the container starts, the server `docker exec`s `GIT_BASELINE_SCRIPT` (as the host uid)
  in the bind-mounted `/workspace`: `git init` (branch `main`), repo-local identity
  `CodeSpar <baseline@codespar.local>` (so the candidate can commit), build/cache dirs in
  `.git/info/exclude`, `git add -A`, one commit `baseline`. It runs at session start, not in the
  image, because the bind mount hides the image's `/workspace`. The commit therefore holds
  exactly the session copy of `workspace/` (a `.git` in a problem workspace is never copied);
  hidden data can't be in it. Best effort: on failure the half-made `.git` is removed, a warning
  is logged and the session runs without a repo. `.git` is hidden from the tree, search, watcher
  and debrief/coach diffs, and any file API/agent file-tool path with a `.git` segment gets 403;
  git itself is only used from the terminal or the agent's `run_command`.
- Terminal: `docker exec` with TTY streamed over `/ws/sessions/<id>/terminal` to xterm
  (resize supported). The Run/Test buttons run manifest commands in a new exec and stream
  output into the bottom panel.
- Files: tree/read/write API on the host side of the bind mount, path-traversal safe;
  a watcher pushes changes (from the terminal or the agent) to the editor.
- Change markers (VS Code dirty diff): `GET /api/sessions/:id/baseline?path=` returns the
  file's content at session start, read from the problem's public `workspace/` with the file
  API's path rules (`content: null` for new files, symlinks and ignored dirs; 409 while
  sealed). The web fetches each baseline once per session, line-diffs it against the buffer
  (`diff`, debounced 200 ms) and draws gutter + overview-ruler markers: green added, yellow
  modified, red triangle for deleted lines. Independent of any git state in the container.
- Search (VS Code style): the session activity bar switches the side bar between Explorer and
  Search (`Ctrl/Cmd+Shift+F`). `GET /api/sessions/:id/search?q=&regex=&caseSensitive=&wholeWord=`
  (flags `1`/`true`) returns matches grouped by file (`path`, 1-based `line`/`column`,
  `length`, a `preview` window + `previewStart`). It runs on the host side of the bind mount
  with the agent `grep` walker and the file API reader: no symlinks, ignored dirs skipped
  (`node_modules`, `.git`, caches…), binary and > 2 MB files skipped. Caps: 2000 matches,
  5000 files, 3 s, lines searched up to 10 000 chars (`truncated: true` when hit). Same origin
  check; 409 while the workspace is sealed, re-checked after the search. The web debounces
  (300 ms); clicking a result opens the file and selects the match.
- Go to definition (Ctrl/Cmd+click, F12, peek): the web loads the workspace's source files
  (`.ts/.tsx/.mts/.cts/.js/.jsx/.mjs/.cjs/.py/.pyi`, through the file API, ≤ 300 files,
  ≤ 256 KB each, ≤ 4 MB total, in tree order) as background Monaco models at
  `file:///workspace/<path>`, shared with the tabs (closed files follow the disk via the
  watcher, open ones their buffer; all disposed when the session page unmounts). A definition
  in another file opens its tab with the range selected (Monaco editor opener).
  - TS/JS: Monaco's TS worker (bundler resolution, `.ts` imports allowed, `allowJs`, eager
    model sync). No `node_modules` in the browser: package symbols don't resolve and semantic
    diagnostics stay off.
  - Python: no language server (containers are offline, the images have no Node for
    pyright); a client-side resolver over the loaded models handles imports (absolute,
    relative, aliases, multi-line, package re-exports), `module.attr`, parameters/locals of
    the enclosing function and file-level `def`/`class`/assignments, then falls back to every
    `def`/`class` of that name (peek when several). No type inference (`self.x`,
    `obj.method` use the name fallback).
- Lifecycle: idle TTL + explicit End; on server start, reap orphan containers by label.
  On SIGTERM/SIGINT the server ends every live session (no debrief, reason `server_restart`)
  and removes its container before exiting.
- arm64 + 16 KB pages: use official `node`/`python` images (no jemalloc-based images).

### Running in Docker (`docker compose up`)

The root `Dockerfile` + `compose.yaml` run CodeSpar itself in one container, so a host only
needs Docker. Choices:

- Image: `node:24-bookworm-slim` + git + `docker-ce-cli`/`docker-buildx-plugin` (Docker's apt
  repo; the server shells out to `docker build`/`docker run` for problem images, validation and
  lockfiles) + `pnpm install --frozen-lockfile`. The Agent SDK's bundled glibc Claude Code
  binary is linked as `/usr/local/bin/claude` (the musl copy is deleted). It runs the same dev
  servers as `pnpm dev` (no production build, no extra dependency): `docker/entrypoint.sh`
  starts `node --import tsx src/index.ts` and Vite, forwards SIGTERM/SIGINT and waits for the
  server to end its sessions (`stop_grace_period: 30s`).
- Network: Vite listens on `0.0.0.0:31411` inside the container (`WEB_HOST`), compose publishes
  it on `${WEB_HOST:-127.0.0.1}:${WEB_PORT:-31411}`; the API stays on the container's
  loopback. Browsers still send `Host`/`Origin` `localhost`, so the §9 checks are unchanged.
- Sibling containers: the host's Docker socket is mounted (`DOCKER_SOCKET`, default
  `/var/run/docker.sock`); root-equivalent access to the host, stated in the README.
- Host paths: bind-mount sources are resolved by the daemon on the host. With
  `CODESPAR_IN_DOCKER=1` (set by the image) the server inspects its own container at startup
  (id from `/proc/self/mountinfo`, else the hostname) and `toHostPath()`
  (`apps/server/src/hostPaths.ts`) rewrites every path it bind-mounts (session workspace,
  validation and lockfile scratch dirs) through the mount holding it (`/app/data` →
  `<clone>/data`). A path on no mount is an error, never an empty mount; startup fails if the
  container can't be inspected. `TMPDIR` is `data/tmp` (emptied at start) so scratch dirs are
  mountable. The session `codespar.instance` label hashes the host path of the data dir, so two
  CodeSpar containers never reap each other's sessions.
- Ownership: `./data` is bind-mounted at `/app/data`; `data/.gitkeep` is tracked so a clone's
  `data/` belongs to the user who cloned it. The entrypoint (root) switches to the uid/gid owning
  `data/` plus the socket's group (`setpriv`), so the server — and the session containers that
  run as the server's uid — write host-user-owned files. A root-owned `data/` falls back to uid
  1000 when that uid can actually create a file there (Docker Desktop / OrbStack shared folders
  show as root-owned but accept any uid, and files land owned by the host user). Otherwise
  (rootless Docker, a daemon-created dir on Linux) or when the uid can't use the socket, the
  server keeps root; `IS_SANDBOX=1` (image env) lets the Claude subscription provider run then.
- Claude subscription: `CLAUDE_CONFIG_DIR=data/claude`; the user logs in once with
  `docker compose exec codespar claude auth login`. API-key providers need nothing extra.

## 5. Event log

Every meaningful action is appended to `data/sessions/<id>/events.jsonl` with a timestamp:
file opened/saved (with diff), workspace search (query, options, match/file counts; logged
server-side, searches less than 1.5 s apart coalesced into the last one), terminal command typed (input line) and its exit/output tail,
Run/Test clicks with result, agent prompt, agent response, agent tool calls, diff
proposed/accepted/rejected (+ time spent before deciding; auto-accepted ones flagged) and
reverted, auto-accept toggles, agent conversation reset, coach hint requested/given, brief
opened, session start/end. Schema in `packages/shared`. This log is the coach's only input.

## 6. Agent panel (the candidate's assistant)

- Providers behind one settings file and one factory per use (agent, coach/debrief,
  generator — `apps/server/src/{agent,coach,llm}/provider.ts`):
  - **Claude subscription** (default) via the Claude Agent SDK
    (`@anthropic-ai/claude-agent-sdk`), using the `claude` CLI login already present on the
    host. Built-in SDK tools are disabled; our tools are exposed through an in-process MCP
    server so the agent only touches the session container.
  - **Anthropic API key** (Messages API, streaming, tool use).
  - **OpenRouter** (OpenAI-compatible `/api/v1/chat/completions`, streamed, function tools).
    The model picker lists only models whose `supported_parameters` include `tools`
    (`GET https://openrouter.ai/api/v1/models`, fetched server-side, cached 30 min).
  - Anthropic model dropdown (both Anthropic providers): `GET /api/settings/models?provider=
    claude-subscription|anthropic-api[&refresh=1]` → `{ provider, models: { id, displayName,
    description? }[], defaultLabel?, source: live|fallback, error? }`. Subscription: the
    Agent SDK's `supportedModels()` (spawns the `claude` CLI, no message sent); API key:
    `GET https://api.anthropic.com/v1/models` with the stored key (header only). Live lists
    are cached 30 min (per key hash for the API); any failure returns a static list with
    the reason, scrubbed of keys (never a 5xx). The form shows `default`, the list, and
    "Other…" which reveals a free-text model id.
- Settings: `data/settings.json` (600) = `{ provider, model?, anthropicApiKey?,
  openrouterApiKey? }`, edited on the `/settings` page (gear at the bottom of the activity
  bar; an in-session dialog — opened from the top bar or the agent panel — loads and shows the
  same form, with the error and a Retry if the load fails). Keys are **write-only**: the API returns
  `hasAnthropicApiKey` / `hasOpenrouterApiKey` booleans, never the value or a mask; error
  messages are scrubbed of keys. One model for everything (agent, coach, debrief, generator);
  `default` = the provider default (`claude` CLI default / `claude-sonnet-5` /
  `anthropic/claude-sonnet-5.5`). The legacy `subscription`/`api-key` + `apiKey` file is
  migrated on read.
- Readiness: `GET /api/settings/status` → `{ provider, model, ready, reason? }` (no model
  call: CLI login for the subscription, key presence + model-id shape for API providers).
  The status bar and the Generate page show `provider · model`; Generate is disabled (and
  the server refuses the job) while not ready. `POST /api/settings/test` makes a real tiny
  call (OpenRouter: `GET /key` + model in the tool list).
- Modes — an **Ask / Agent** toggle in the panel header (like Cursor Ask/Agent, Copilot
  Ask/Agent, Claude Code plan mode):
  - **Ask** (`chat`): read tools only; the agent answers and may show snippets, never edits
    or runs anything. It is an everyday assistant, not the coach (no Socratic refusals), but
    tuned for a timed exercise: it answers exactly what was asked, briefly, and does not
    volunteer the full solution, extra steps or unrequested code; an explicit request for the
    code/fix/solution is honoured. **Agent** (`edit`): read tools + `propose_edit` and
    `run_command`.
  - The problem's `agent.mode` is the **maximum**: `edit` problems start in Agent and the
    candidate may switch freely; `chat` problems are Ask-only (Agent is disabled; a
    `set_mode: edit` is refused server-side).
  - Per session, held by the server (in memory; a new tab gets the current mode, a server
    restart falls back to the maximum). A switch applies from the next prompt; a running turn
    keeps its mode. WS: client `{type:'set_mode', mode}`; server `ready` carries `mode` +
    `maxMode`, and `{type:'mode', mode, maxMode}` is broadcast on change.
  - Each turn only advertises the tools of its mode to the model (Ask never sees the write
    tools) and the write tools also refuse outside `edit` (defence in depth). The system
    prompt names the mode.
  - Event log: `agent_mode_changed {from, to}` and `agent_prompt.mode`. The coach/debrief
    snapshot counts Ask vs Agent prompts, switches, and whether the candidate asked before the
    agent's first proposed edit/command (rubric item 3, "agent usage").
- Tools (every provider): `list_files`, `read_file`, `grep`, and in Agent mode
  `propose_edit` (shown as a diff, the candidate accepts/rejects) and `run_command`
  (candidate approves; runs in the container; output returned).
- Auto-accept — two checkboxes under the panel header (Agent-capable problems only; both
  **off** by default; they only act in Agent mode):
  - **Auto-accept edits**: a `propose_edit` is written at once, still shown as a diff card
    ("Diff auto-applied") with **Revert**. The tool result tells the model the candidate has
    not reviewed it yet.
  - **Auto-run commands**: a `run_command` runs without the Approve step (shown as "Command
    auto-run"). No per-command allowlist (out of scope).
  - Per session, held by the server in memory like the mode (a new tab gets it, a server
    restart resets to off; chat-only problems keep both off). Read at each proposal, so a
    change applies even mid-turn. WS: client `{type:'set_auto_accept', edits?, commands?}`;
    `ready.autoAccept` and a broadcast `{type:'auto_accept', autoAccept}`.
  - **Revert** (any applied agent edit, auto or manual): client `{type:'revert',
    proposalId}` → server `{type:'reverted', proposalId, ok, message?}`. It restores the
    previous content through the file API only if the file still holds exactly what the agent
    wrote (never clobbers later changes); a file the agent created is not deleted (the
    candidate removes it). The last 50 applied edits per session are revertible.
  - Event log: `agent_auto_accept_changed {edits, commands}`; auto decisions are
    `diff_decided`/`command_decided` with `auto: true` and `decisionMs: 0`; `diff_reverted
    {proposalId, path}`. The coach/debrief snapshot counts auto-accepted diffs, auto-run
    commands and reverts **apart** from the "accepted in < 5 s" metric (rubric item 3: an
    auto-accepted edit was never reviewed; reviewing/reverting it afterwards counts for them).
- Chat UX:
  - **Scroll**: the chat follows new content only while the reader is at (or within ~40 px
    of) the bottom. Scrolling up (wheel/touch/keys/scrollbar) detaches at once, even
    mid-stream; scrolling back to the bottom re-attaches. While detached, new content shows a
    floating "↓ Jump to latest" button. Same hook (`useStickToBottom`) in the Coach tab.
  - **Working indicator** (pulsing dots + label at the end of the chat, `role=status`) while a
    turn runs: "Thinking…" before the first token and between tool calls, "Responding…" while
    text streams, the running tool ("Reading files…", "Searching the code…", "Running
    command…", …), and a static "Waiting for your approval" on a pending diff/command. Gone on
    `turn_end` or `error`. The Coach tab shows the same indicator while a hint is generated.
  - Sending a prompt (agent or coach) re-attaches the view to the bottom.
  - **New conversation** ("+ New" in the panel header; disabled while a turn runs — Stop
    first): client
    `{type:'reset'}` → the server clears the provider's cross-turn context (the subscription
    provider's Agent SDK transcript id, `data/sessions/<id>/agent-session.json`; the API-key
    and OpenRouter providers build their messages per turn and keep none), logs
    `agent_conversation_reset` and broadcasts a sequenced `{type:'conversation_reset'}` that
    clears every tab's chat (a resuming socket replays it in order; a reload starts empty
    anyway). Refused with an `error` while a turn runs. Mode and auto-accept are kept.
- The agent gets the brief + open file as context but never hidden data. It behaves like a
  normal coding assistant (it is not the coach).
- **Token usage** (agent and coach):
  - Claude subscription calls run isolated (`apps/server/src/llm/sdkIsolation.ts`): no host
    settings (`settingSources: []`), only our MCP server (`strictMcpConfig`), claude.ai
    connectors off. Otherwise the CLI loads the account's claude.ai connectors and injects their
    tool definitions into every call after the first tool call (measured ≈ 340k input tokens
    per call) — and the candidate's agent must not have those tools anyway.
  - Open file: inlined up to 40 000 chars (then truncated, the model uses `read_file`). With
    the subscription (which resumes the conversation) an open file already sent unchanged is
    referenced by path only (per-session digest, in memory).
  - Tool output caps: `read_file` 60 000 chars by default (`maxBytes` can ask for more),
    `grep` 40 000 chars / 100 matches by default, `run_command` first 4 000 + last 12 000 chars.
  - Anthropic API key: prompt caching — `cache_control` on the system prompt (caches the tool
    schemas too) and on the last block of the latest message of each tool-loop hop. Coach: on
    the system prompt and on the stable prefix of the hint prompt (brief + interviewer notes,
    placed first).
  - Every agent turn and coach hint appends a line to `data/sessions/<id>/usage.jsonl`
    (server-side, numbers only): kind, provider, model, mode, ok, duration, prompt-part sizes
    in chars (system, brief, prompt, open file / notes, diff, cache prefix), the provider's
    usage (`calls`, `inputTokens`, `outputTokens`, `cacheCreationInputTokens`,
    `cacheReadInputTokens`, `costUsd` when reported — list price, not what a subscription
    bills) and extras (tool calls + output chars, open file reused, guard attempts). The same
    line is logged as `llm usage (agent|coach)` in the server log.
- Connection resilience (`/ws/sessions/:id/agent`): the path may go through reverse
  proxies (e.g. nginx, default `proxy_read_timeout` 60–90 s), so idle sockets must carry traffic.
  - Heartbeat: the server sends a WebSocket ping frame on every socket (agent, terminal,
    session events) every 25 s and terminates peers that miss a pong; the agent client also
    sends `{type:'ping'}` every 20 s (server answers `pong`) and replaces a socket that has
    been silent for 45 s.
  - Resume: turn messages carry a per-session `seq`; the server keeps the latest ones (4 MB
    per session) and `ready` returns `{ busy, stream, resumeFrom }`. A reconnect sends
    `?stream=<id>&since=<last seq>` and gets the missed messages replayed (a fresh client
    mid-turn gets the running turn so far). A turn keeps running for 120 s without any socket
    before it is stopped.
  - UI: the "Connection lost; reconnecting…" banner only shows after 3 s offline; the first
    retry is after 250 ms, then backoff up to 5 s.

## 7. Coach (LLM-as-judge)

- Input: brief, hidden manifest data (bugs, hints, notes), the event log, current diff vs
  the pristine workspace. Same provider settings as the agent (separate system prompt).
- **On demand** ("Coach" button, optional question): returns a short hint. Escalation: each
  further request on the same topic climbs the hint ladder; it may comment on process
  ("you changed code before reproducing the bug", "you accepted that diff in 4 s without
  reading it"). **Never** gives code or the exact fix — enforced by the prompt plus an output
  check (reject/regenerate if the reply contains code blocks or patches matching the
  solution).
  The hint prompt puts the stable part first (brief, interviewer notes) then the question,
  authorized rung, process snapshot, last 40 events and the diff vs pristine (capped at
  24 000 chars for a hint; the debrief keeps 40 000).
- **Silent observer**: every 25 new events or 5 minutes (polled every 5 s, never per
  keystroke), writes private notes to `coach-notes.jsonl` (used by the debrief, not shown
  live). The notes are computed from the event log, **without any model call** (0 tokens).
- **Debrief** (End or timer): runs visible + hidden tests in the container, then produces a
  report: bugs found/fixed, feature status, test results, timeline highlights, and scores
  (1–5 + justification) on the default rubric:
  1. Problem understanding & exploration before editing
  2. Debugging method (reproduce → hypothesis → verify)
  3. Agent usage: context given, precise prompts, critical review of agent output,
     not blindly accepting, delegating the right things
  4. Verification (tests run, edge cases, regressions)
  5. Code quality of the final diff
  6. Time management
  Plus 3 concrete things to do better next time. Reports kept in a Sessions history page.
- **Report page (public vs revealed)**: by default the browser gets the public projection
  (`GET /api/sessions/:id/report`): scores/weights, fix and feature statuses, visible test
  output, graded exit code, a deterministic timeline — and, per axis, a **spoiler-free
  justification**. The coach writes two texts per score: `justification` (detailed, may name
  bugs/files) and `publicJustification` (process only: how the candidate worked, never what or
  where the bugs are). The server exposes `publicJustification` only if it contains no hidden
  literal (bug ids, locations and their file/function names + inflections, symptoms, hints,
  acceptance lines, solution/notes lines, hidden test file names; case-insensitive) and nothing
  code-like (backticks, file names, paths); otherwise it is withheld whole, never partially
  redacted. Reports stored before this existed show a fallback line pointing at "Show
  solution". Everything else coach-written (bug evidence, feature summary, coach timeline,
  improvements, detailed justifications) plus ids/locations, acceptance, hidden-test output,
  solution and notes appears only after **Show solution** (`?reveal=1`), in one panel rendered
  below the toggle: nothing above the toggle changes on reveal/hide, so the page doesn't jump.

## 8. Problem generator

- Input: a job offer URL or pasted text (+ optional target language/difficulty/duration).
- Steps: extract company, product, stack, seniority → pick a realistic mini-domain from the
  company's business → generate the package (workspace, brief, tests, hidden tests,
  solution.patch, bugs with hint ladders, notes) → run `validate` in Docker and iterate until
  valid (max N rounds) → save to `data/problems/<slug>/`.
- **Company research** (step `research`, `apps/server/src/generator/research.ts`), between the
  offer analysis and the design: reads public pages so the mini-domain mirrors the company's
  real business.
  - sources: a keyless web search (DuckDuckGo lite: result titles + snippets for
    "<company> <product>" and "<company> engineering blog tech stack"; no API key, no
    settings), the company homepage (analysis `website`, a non-job-board URL in the offer, the
    offer URL when it is on the company's own domain, else the search result whose domain
    matches the company name), then the best same-site links from it (engineering / about /
    product / customers / careers; legal, login and files skipped).
  - bounded: max 7 fetches (searches included), 8 s per fetch transport, 2 MB per page, 60 s
    for the whole step, 5 000 chars per page and 20 000 in total. Every fetch goes through
    `fetchPage` (SSRF guard, re-validated redirects).
  - the page text goes to the model as untrusted data ("Build a company profile") → summary,
    business entities, stack, engineering hints, scale, known interview format, domain ideas
    and a chosen domain (each field length-capped). The public part is the `company` event
    (`CompanyProfile` in `packages/shared`); the design prompt gets it as `<company_profile>`
    and the chosen domain replaces the offer analysis' domain (second `offer` event).
  - never fatal: unknown company, no page fetched, invalid summary or any error → step `done`
    with "…, using the offer only" and the design runs on the offer alone. A cancel still
    aborts. Fetched sources are kept in the run folder (`research.json`).
  - UI: "Researching <company>…" in the output, then a "Company profile" panel (summary,
    entities, stack, engineering, scale, interview format, source links) in the job view.
- **Size target** (`apps/server/src/generator/calibration.ts`, `sizeTarget(seniority,
  duration)`, research doc §5): real AI-assisted rounds use a codebase of a few hundred lines
  the candidate maps in ~5 minutes. Seniority comes from the offer analysis (junior / mid /
  senior / staff-lead → staff uses the senior size; unknown → mid); duration bands: ≤ 52 min →
  45, ≤ 67 → 60, longer → 75–90.

  | Seniority | 45 min | 60 min | 75–90 min |
  |---|---|---|---|
  | junior | 5–8 files, 250–450 LOC | 6–10, 300–550 | 8–12, 400–700 |
  | mid | 6–10, 350–600 | 8–12, 450–800 | 10–15, 600–1,000 |
  | senior / staff | 8–12, 450–750 | 10–15, 600–1,000 | 12–18, 800–1,300 |

  - "files" = what the candidate reads: **source + test files**. Fixed config and boilerplate
    (`package.json`, lockfiles, `tsconfig*`, `vitest.config.*`, `pyproject.toml`,
    `requirements.txt`, `conftest.py`, `__init__.py`, `.gitignore`, README, Dockerfile) and
    data fixtures are not counted; every workspace file counts towards a separate cap
    (`maxTotalFiles` = max files + 8). LOC = non-blank source + test lines.
  - The target is in the system prompt (once the offer is analysed) and the design prompt,
    with layout rules: a few cohesive modules (model, core logic, one adapter/IO module, entry
    point, data/fixtures folder), no single-function files, no index/barrel files that only
    re-export, at most 2 folder levels under `src/` (or the package), a few test files (one per
    main module). The reference prompt asks for exactly the planned files.
  - Gates are soft: the design's file plan is checked (too many source + test files or files
    in total, barrels, deep folders) and the design is retried once with that feedback, then
    accepted; after validation round 1 the calibration advice (counts vs target, deep folders,
    barrel files) goes into the repair prompt. A size miss never fails a job.
  - The `validation` progress event carries the calibration: `files` (source + test),
    `sourceFiles`, `testFiles`, `totalFiles`, `loc`, the `target` and the in-range flags; the
    CLI and the Generate page print both counts next to the target.
- Exposed as a CLI (`pnpm generate --offer <url|file>`) and a UI form (job runs on the server,
  progress streamed). Generation never shows the bugs to the user in the UI.
- **Brief structure** (`apps/server/src/generator/brief.ts`, prompt in `prompts.ts` docsPrompt):
  `# <title>` then these `##` sections in order — `Context` (team, product, time budget, "not
  expected to finish everything"), `What you're working on` (orientation in ≤ 12 lines that
  names, by workspace path, the 2–4 files to start from — entry point, core logic, where the
  tests live — chosen by role, never by where a problem is), `Your tasks`
  (`### Task 1 — …` numbered in order: one symptom-only support ticket per bug, the feature last
  with its contract; every task ends with a `**Done when:**` line), optional `Open questions`
  (only points the hidden tests do not check, flagged as left open on purpose: decide and state
  the assumption), optional `Stretch (optional, not graded)`, `Constraints and AI usage`,
  `How to run and test` (must give the test command), `What "done" looks like` (incl. the
  end-of-session summary of what is unfinished or risky). The docs step rejects a brief that
  misses a section/task/"Done when", has a tour longer than 12 lines or naming fewer than 2
  workspace files/folders (README excluded), or leaks hidden data (bug ids, hint wording, mechanisms,
  hidden test file names, "planted"/"intentionally introduced" wording) or uses the offer's
  real company name, and regenerates it with the reasons as feedback (3 attempts, then the job
  fails; nothing is saved). Before the checks, `normalizeBrief` puts a blank line before a
  `**Time: …**` or `**Done when:**` line glued to the previous paragraph/blockquote. The docs
  prompt gets the starting-workspace versions of the files with bugs (`<starting_code>`) and
  must compute every ticket example (observed value, direction) from them.
- **Bug count** (`bugTarget(duration)` in `calibration.ts`, research doc §5/§7 #2): 1 bug
  (visible) in the 45-minute band (≤ 52 min), 2 from 60 minutes (one visible, one hidden-only
  reported as a ticket). Difficulty and seniority never add bugs (difficulty only sets how
  subtle the bug and how open the feature are). Hard gate: 1–2 bugs of different kinds, ≥ 1
  caught by a visible test; a count that does not fit the duration is a soft gate (one design
  retry, then accepted).
- **Fictional names**: the design returns a fictional `company_name`; prompts forbid the
  offer's company and any real company/competitor, `company_context` is the sector only. Checks
  (`companyNameTokens`/`realNamesIn` in `design.ts`, whole-word, case-sensitive: the full name
  and each distinctive capitalised word): design title/company_name/company_context/summary
  and "X-like" in `company_context` (soft, one retry), brief (docs retry), workspace READMEs
  (static check → repair round).
- **Run command**: `commands.run` (`npm start` / `python -m <pkg>`) takes no arguments; the
  conventions and reference prompt require a demo on the bundled sample data that exits 0, or a
  server; validation runs it on the pristine workspace (see §3), failures go to repair.
- **TypeScript lockfile**: after the reference step, `generateLockfile` (`lockfile.ts`) runs
  `npm install --package-lock-only --ignore-scripts` on the template `package.json` in a
  throwaway `node:24-bookworm-slim` container with network (labels `codespar.dev=1`,
  `codespar.lockfile=1`, host uid, `--cap-drop ALL`); `package-lock.json` is template-owned in
  the workspace and the problem Dockerfile installs with `npm ci`. Failure fails the job.
- Calibration against real AI-assisted interview formats (sources, seniority × duration
  table, brief template, planned generator changes): `docs/RESEARCH-real-interviews.md`.
- Offer URLs are fetched by the shared page fetcher (`apps/server/src/net/fetcher.ts`,
  `fetchPage`; also used by the company research):
  - transports in order: **impersonated Safari** (`impit`, Rust/napi with prebuilt arm64
    binaries, profile `ios18`: real Safari TLS + HTTP/2 fingerprint) → plain Node http(s) with
    desktop Safari headers. The next transport is tried on error, bot-protection page
    (401/403/429, Cloudflare/DataDome/PerimeterX/Imperva/Akamai/AWS WAF challenge) or non-2xx.
  - http(s) only, no credentials in URLs, manual redirects (max 5, each hop re-validated,
    cookies carried within one fetch), 20 s per transport, 5 MB decoded-size cap.
  - **SSRF guard** (`net/ssrf.ts`): every hop is resolved and refused if any address is
    private, loopback, link-local, CGNAT/Tailscale, multicast, reserved, or an IPv4-mapped /
    NAT64 / 6to4 form of those; `localhost`/`.local`/`.internal`/`.home.arpa` names are refused
    unresolved. The check also runs inside the socket's DNS lookup (plain transport) and in a
    loopback CONNECT proxy that impit is forced through (`net/guardProxy.ts`, random
    credential, tunnels only), so the vetted IP is the one dialled (no DNS-rebinding window).
  - board quirks in `generator/offer.ts`: LinkedIn `/jobs/view/<id>` → the public guest job
    endpoint; Indeed's embedded `sanitizedJobDescription`; JSON-LD with an entity-encoded type.
  - still blocked → the job fails with "`<host>` blocked automated access — paste the offer
    text instead" and the UI offers a button that reopens the form on the offer.txt tab.
- Jobs (one at a time) live in server memory: `GET /api/generate/jobs` lists running + recently
  finished jobs (24 h, last 10) with public fields only (status, inputs echo — a pasted offer
  as its length —, title, problemId; no events). `GET /api/generate/jobs/:id/events` (SSE)
  replays the job's past events then streams live; events carry `id: <index>` so a
  reconnect with `Last-Event-ID` resumes without duplicates; a `ping` event every 15 s lets
  the page detect a dead stream; open streams are ended on shutdown.
- The Generate page survives a reload: it follows `/generate?job=<id>`, else the job stored
  in localStorage (until its final result has been shown), else a job running on the server.
  It restores the log, inputs summary, Cancel and the result link. A job the server no longer
  knows (restart) shows a "gone" notice (or, for a stale stored id, just the form). The
  status bar of the other pages shows "Generating a problem…" while a job runs.

## 9. Security

- Single user, no auth: keep it on localhost or a private network/VPN. Still: no host shell
  (the terminal is a container exec), container limits, offline containers, path-safe file API,
  secrets server-side only.
- Host allow-list: `CODESPAR_ALLOWED_HOSTS` (comma-separated hostnames; `host:port` and full
  origins are reduced to the hostname; wildcards are ignored) is read by both the Vite dev server
  (`server.allowedHosts`, DNS-rebinding guard) and the API's Origin check
  (`apps/server/src/sessions/origin.ts`, cross-site WebSocket hijacking guard on the session,
  agent, coach, debrief and settings HTTP/WS routes). Loopback (`localhost`, `127.0.0.1`,
  `[::1]`) is always allowed; matching is exact on the hostname. Requests without an Origin
  header (CLI tools) are allowed. Parser: `packages/shared/src/allowedHosts.ts`.
- Never read or print dotenv files (agent hook blocks it). Settings live in `data/settings.json`
  (mode 600, atomic writes); API keys never leave the server except in the provider's
  auth header (no echo in responses, logs or error messages). The settings API has the same
  origin check as the session/agent routes.

## 10. Out of scope (v1)

Voice "thinking aloud" (STT), multi-user, mobile layout, direct integrations with other LLM
vendors (they are reachable through OpenRouter), per-use models (one model for everything).
