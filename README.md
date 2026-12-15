# CodeSpar

**Practise AI-assisted live-coding interviews, on your own machine.**

CodeSpar gives you a small, realistic codebase with a few planted bugs and one feature to add,
an IDE in the browser, and an AI coding agent to work with, the way more and more companies
now run their coding rounds. A coach watches the session, gives hints on demand without
spoiling the answer, and writes a graded debrief when you finish.

- **Practise for the job you're applying to.** Paste the URL of a job offer, or just paste its
  text (a job description, a LinkedIn post, a recruiter's email…), and CodeSpar generates a
  problem in that company's business domain, in TypeScript or Python.
- **Use your Claude subscription.** If you have Claude Pro or Max with Claude Code, CodeSpar
  runs on it: no API key needed. An Anthropic API key or an OpenRouter key work too.

![A CodeSpar session: file tree, editor, brief and the agent panel in Ask mode](docs/images/session.png)

## Contents

- [Why](#why)
- [Features](#features)
- [How it works](#how-it-works)
- [Requirements](#requirements)
- [Install and run](#install-and-run)
  - [Run from source](#run-from-source-development) · [Configuration](#configuration) ·
    [Where your data lives](#where-your-data-lives) ·
    [Access from another machine](#access-from-another-machine)
- [Providers and models](#providers-and-models)
  - [Claude subscription](#claude-subscription) · [Anthropic API key](#anthropic-api-key) ·
    [OpenRouter](#openrouter) · [Token usage](#token-usage)
- [Problems](#problems)
  - [Generate a problem from a job offer](#generate-a-problem-from-a-job-offer-url-or-text) ·
    [Validate a problem](#validate-a-problem) · [Problem format](#problem-format)
- [Development](#development) · [Contributing](#contributing)
- [License](#license)

## Why

Live-coding interviews are changing. Several companies (Meta, Canva, DoorDash and others) now
run rounds where you work in an existing codebase **with** an AI assistant: you're judged on
how you explore, debug, prompt, review the agent's output and verify, not on typing an
algorithm from memory. That is a skill you can practise. Sources, formats and how the problems
are calibrated: [`docs/RESEARCH-real-interviews.md`](docs/RESEARCH-real-interviews.md).

## Features

- **Problems generated from a job offer**: give a job offer URL or paste any text that
  describes the role (job description, post, email). CodeSpar researches the company, designs
  a problem in its business domain, and validates it in Docker before saving it. See
  [Generate a problem](#generate-a-problem-from-a-job-offer-url-or-text).
- **Problems sized like real rounds**: a small project you can find your way around in a few
  minutes (a few hundred lines, roughly 5–15 source and test files, scaled with seniority and
  duration) in TypeScript or Python, with planted bugs and one feature, a brief written as
  support tickets, visible tests, and hidden tests used for grading. Two seed problems are
  included.
- **IDE in the browser**: file tree, search, Monaco editor (tabs, go to definition, change
  markers), a real terminal, Run/Test buttons, resizable panes.
- **One Docker container per session**: offline by default, non-root, memory/CPU/PID limits,
  with a git baseline commit so you can `git diff` your work. The terminal and every command
  run in the container, never on your host.
- **AI coding agent**: Ask mode (read-only) or Agent mode (proposes edits as diffs you accept
  or reject, runs commands after your approval), with optional auto-accept.
- **Coach**: hints on demand that climb a ladder from vague to specific and never give code or
  the exact fix. It also watches your process ("you accepted that diff in 4 s").
- **Graded debrief**: when you end the session (or the timer runs out), visible and hidden
  tests run, and the coach scores six axes (exploration, debugging method, agent usage,
  verification, code quality, time management) with three things to improve. The report hides
  spoilers until you click **Show solution**. Past sessions are kept in a history page.
- **Runs on your Claude subscription** (Pro/Max with Claude Code), or on an Anthropic API key or
  an OpenRouter key. See [Providers and models](#providers-and-models).

![The problem list](docs/images/problems.png)

## How it works

```
apps/web         Vite + React + Tailwind: the IDE shell (Monaco, xterm.js, TanStack Query)
apps/server      Fastify + WebSockets: problems, sessions (dockerode), agent, coach, debrief,
                 generator, settings
packages/shared  zod schemas and types shared by web and server
problems/        seed problems (committed)
data/            your settings, sessions and generated problems (gitignored)
```

- The Vite dev server serves the UI and proxies `/api` and `/ws` to the Fastify server, so the
  browser only talks to one origin.
- Starting a session copies the problem's `workspace/` to `data/sessions/<id>/`, builds the
  problem image once (cached by content hash) and starts a container with the workspace
  bind-mounted at `/workspace`. Hidden files are never mounted or sent to the browser.
- The agent and the coach use the LLM provider you configure in Settings. The agent only has
  CodeSpar's own tools (list/read/grep files, propose an edit, run a command in the container);
  the coach has no tools and sees the hidden data (bugs, hint ladders, interviewer notes) plus
  the session's event log.
- Everything you do (files opened and saved, commands, prompts, accepted or rejected diffs,
  hints) goes to `data/sessions/<id>/events.jsonl`, which is what the coach grades.

Full specification: [`docs/SPEC.md`](docs/SPEC.md). Problem format:
[`docs/PROBLEMS.md`](docs/PROBLEMS.md).

## Requirements

- **Docker** (Docker Engine with Compose v2, or Docker Desktop). That's all for
  `docker compose up`; running from source also needs Node.js and pnpm
  (see [Run from source](#run-from-source-development)).
- An LLM provider: a Claude Pro/Max subscription, an Anthropic API key, or an OpenRouter key
  (see [Providers and models](#providers-and-models)).

Notes:

- Works on **x86_64 and arm64**. Problem images use official `node`/`python` base images.
  CodeSpar is developed and tested on Linux (including a Raspberry Pi 5 with 8 GB); macOS
  (Docker Desktop) and Windows (WSL 2) are less tested.
- **Raspberry Pi OS** disables the memory cgroup by default, so Docker can't enforce the
  session memory limit. The server prints a warning at startup; to fix it, add
  `cgroup_enable=memory` to `/boot/firmware/cmdline.txt` and reboot.
- Session containers run as your host user id (so files they create stay editable), offline,
  with 1.5 GB RAM, 2 CPUs and 256 processes. Building a problem image the first time needs
  network access and takes a minute or two.

## Install and run

```sh
git clone https://github.com/simon-hv/CodeSpar.git
cd CodeSpar
docker compose up
```

The first run builds the CodeSpar image (a few minutes, about 2 GB). Then open
<http://localhost:31411>, go to **Settings** (gear at the bottom left) to pick a provider, and
click **Start session** on a problem. Check the API with `curl localhost:31411/api/health`.

Stop it with **Ctrl+C** (or `docker compose down` if you started it with `-d`): CodeSpar ends
the live sessions and removes their containers first. Your data stays in `data/`. After a
`git pull`, run `docker compose up --build` to rebuild the image.

**Security: the CodeSpar container gets the host's Docker socket.** It starts one container
per session through your Docker daemon, so `compose.yaml` mounts `/var/run/docker.sock`.
Access to that socket is root-equivalent access to your machine: anything that takes over
the CodeSpar container controls your host's Docker, and therefore your host. That is why the
UI is only published on `127.0.0.1` by default; read
[Access from another machine](#access-from-another-machine) before changing that.

How it runs in Docker:

- One container runs the web UI (port 31411, the only one published) and the API server, the
  same dev servers as `pnpm dev`. Sessions, problem validation and generation run in sibling
  containers on your host's Docker, exactly as from source.
- The container switches to the user that owns `data/` (normally you: the directory comes
  with the clone), so everything written there, including session workspaces, stays yours.
- Rootless Docker: point compose at your socket, e.g.
  `DOCKER_SOCKET=$XDG_RUNTIME_DIR/docker.sock docker compose up`.

### Run from source (development)

Needs **Node.js ≥ 22**, **pnpm** and **Docker**, with the `docker` CLI on the `PATH` and your
user allowed to use the daemon (CodeSpar talks to the default socket, or to `DOCKER_HOST` if
set).

```sh
npm install -g pnpm   # skip if pnpm is already installed (or use `corepack enable`, see below)
pnpm install
pnpm dev
```

`pnpm dev` runs the web dev server on `127.0.0.1:31411` and the API server on
`127.0.0.1:31412`, with hot reload. The exact pnpm version is pinned in the `packageManager`
field of `package.json`, and you don't need to match it yourself: pnpm 10 or later downloads
and runs the pinned version automatically. [Corepack](https://github.com/nodejs/corepack)
(`corepack enable`) works too; it is bundled with Node.js 22–24 but not with Node.js 25 and
later, where you first need `npm install -g corepack`.

### Configuration

Everything is optional. With Docker, set the variables in the shell that runs compose, for
example `WEB_PORT=8080 docker compose up`; compose reads them (and a `.env` file next to
`compose.yaml`, if you keep one) and the defaults are in `compose.yaml`. From source, set them
in the environment of `pnpm dev`, for example `WEB_PORT=8080 SERVER_PORT=8081 pnpm dev`.

| Variable                 | Default                  | Effect                                                                 |
| ------------------------ | ------------------------ | ---------------------------------------------------------------------- |
| `WEB_PORT`               | `31411`                  | Port of the web UI (the one you open).                                 |
| `WEB_HOST`               | `127.0.0.1`              | Address the web UI listens on (with Docker: the host address the port is published on). `0.0.0.0` makes it reachable from your LAN. |
| `CODESPAR_ALLOWED_HOSTS` | (none)                   | Comma-separated extra hostnames allowed in `Host`/`Origin` headers.    |
| `SESSION_IDLE_TTL_MS`    | `1800000`                | A session with no activity for this long is stopped (30 min).          |
| `LOG_LEVEL`              | `info`                   | Server log level.                                                      |
| `DOCKER_SOCKET`          | `/var/run/docker.sock`   | Docker only: the host's Docker socket to mount.                        |
| `SERVER_PORT`            | `31412`                  | From source only: port of the API server, set it for `pnpm dev` so the web proxy follows. |
| `SERVER_HOST`            | `127.0.0.1`              | From source only: bind address of the API server. Keep it on loopback: the web proxies it. |
| `MOCK_CODING_DATA_DIR`   | `<repo>/data`            | From source only: where settings, sessions and generated problems are stored. With Docker it is always `./data`. |

### Where your data lives

Everything CodeSpar writes goes to `data/` at the repository root (gitignored), whether it
runs in Docker (`./data` is mounted into the container, so it survives `docker compose down`
and rebuilds) or from source:

- `data/settings.json`: provider, model and API keys, written atomically with mode `600`.
  Keys are write-only from the UI: the browser only ever learns whether a key is set.
- `data/sessions/<id>/`: your workspace copy, the event log, token usage and the debrief.
- `data/problems/<slug>/`: generated problems.
- `data/generator/`: generator run logs.
- Docker only: `data/claude/` (the Claude subscription login, see
  [Claude subscription](#claude-subscription)) and `data/tmp/` (scratch, emptied at start).

Deleting `data/` resets CodeSpar. With Docker, keep the empty `data/` directory (or recreate
it as your user): if it is missing, the Docker daemon recreates it owned by root, and CodeSpar
then runs as root.

### Access from another machine

**CodeSpar has no authentication.** Anyone who can reach it can use your LLM provider and run
commands in session containers, and with Docker the CodeSpar container also holds your host's
Docker socket (see the security note in [Install and run](#install-and-run)). Keep it on
localhost, or on a private network or VPN you trust. Never expose it directly to the internet.

By default the web UI is only reachable from your machine (from source both servers listen on
loopback; with Docker the port is published on `127.0.0.1` only). The web server rejects
unknown `Host` headers and the API rejects browser `Origin` headers that aren't `localhost`,
`127.0.0.1` or `[::1]` (protection against DNS rebinding and cross-site WebSocket hijacking).
To use it from another machine on a private network:

```sh
# open it as http://my-server.lan:31411
WEB_HOST=0.0.0.0 CODESPAR_ALLOWED_HOSTS=my-server.lan docker compose up
# or, from source
WEB_HOST=0.0.0.0 CODESPAR_ALLOWED_HOSTS=my-server.lan pnpm dev
```

Behind a reverse proxy on the same machine, keep `WEB_HOST` on loopback, point the proxy at
`127.0.0.1:31411` (forward WebSocket upgrades), and list the public hostname in
`CODESPAR_ALLOWED_HOSTS`. Matching is exact on the hostname; wildcards are ignored. Put your
own authentication in front (VPN, proxy auth) if the proxy is reachable by anyone else.

## Providers and models

Pick the provider and the model in **Settings**. One provider and one model are used for
everything: the agent, the coach, the debrief and the generator. **Test connection** in Settings makes a
tiny real call to check the configuration. The status bar shows the active `provider · model`.

| Provider                      | Authentication                                         | Default model (`default`)          | Model list in Settings                                         |
| ----------------------------- | ------------------------------------------------------ | ---------------------------------- | -------------------------------------------------------------- |
| **Claude subscription** (default) | The `claude` CLI logged in on the server machine     | Whatever the `claude` CLI picks    | Live from the CLI (fallback: `opus`, `sonnet`, `haiku` aliases) |
| **Anthropic API key**         | Your key from the Claude Console                       | `claude-sonnet-5`                  | Live from `GET /v1/models` with your key                       |
| **OpenRouter**                | Your OpenRouter key                                    | `anthropic/claude-sonnet-5.5`      | Live from OpenRouter, only models that support tool calling    |

Model lists are cached for 30 minutes. For the Anthropic providers, **Refresh** reloads the
list, and if it can't be loaded Settings shows a built-in list with the reason. Their
dropdown also has **Other…** to type any model id; the OpenRouter picker is a filterable list.
Anthropic ids have no `/`, OpenRouter ids are `vendor/model`: a mismatch is reported in Settings
and the provider is marked not ready. Other vendors (OpenAI, Google, …) are reachable through
OpenRouter; there is no direct integration.

### Claude subscription

**This is the default provider: if you have a Claude Pro or Max plan, you don't need an API
key.** CodeSpar drives the official Claude Code CLI through the
[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview). You log in once with
your own Claude account (Pro, Max or another plan that includes Claude Code); Settings shows
an error until you do.

**With Docker**, the image already contains the Claude Code CLI (the one bundled with the
Agent SDK); you don't need it on your host. While CodeSpar runs, in another terminal:

```sh
docker compose exec codespar claude auth login
```

Open the URL it prints, sign in, and paste the code back. The login is stored in
`data/claude/` (like your API keys in `data/settings.json`, keep `data/` private) and survives
restarts and rebuilds. `docker compose exec codespar claude auth status` should report
`"loggedIn": true`. A login you already have on your host (`~/.claude`) is not used: the
container has its own.

**From source**, it needs:

1. [Claude Code](https://code.claude.com/docs/en/setup) installed on the machine that runs the
   CodeSpar server, so that `claude` is on the `PATH`.
2. You logged in once, as the user that runs CodeSpar: run `claude auth login` (or `claude`
   then `/login`). `claude auth status` should report `"loggedIn": true`.

CodeSpar never sees, reads or stores your Claude credentials: the CLI authenticates through
Anthropic's own login flow. Calls run isolated: CodeSpar disables Claude Code's built-in tools,
your local Claude Code settings and plugins, and your claude.ai connectors, and only exposes
its own tools. An `ANTHROPIC_API_KEY` in the server's environment is ignored for this
provider, so usage always comes from your subscription.

**Terms of use.** This provider is meant for personal use: you, running CodeSpar on your own
machine, with your own Claude account. Anthropic does not allow third-party developers to offer
claude.ai login, or to route other people's requests through Free/Pro/Max credentials
([Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview#license-and-terms),
[Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use)).
So don't host CodeSpar for other people on your subscription; use the API key provider for
that. As of October 2026, Agent SDK usage signed in with a Claude plan draws from your plan's
usage limits
([Claude Help Center](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)).
These terms change; check the linked pages.

### Anthropic API key

Paste a key from the [Claude Console](https://platform.claude.com/) in Settings. It is stored in
`data/settings.json` and only sent to `api.anthropic.com` in the `x-api-key` header. Usage is
billed to your API account. The agent and the coach use prompt caching to keep costs down.

### OpenRouter

Paste an [OpenRouter](https://openrouter.ai/) key. The agent needs tool calling, so the
model list only shows models whose OpenRouter metadata includes `tools`. Requests identify the
app as CodeSpar (`HTTP-Referer`/`X-Title` headers).

### Token usage

Each agent turn and coach hint appends token counts (and the cost the provider reports) to
`data/sessions/<id>/usage.jsonl` and to the server log. Generating a problem makes several
large calls (offer analysis, company research, design, reference code, hidden tests,
workspace, brief, plus repair rounds when validation fails), so it uses far more tokens than a practice session.

## Problems

Two seed problems ship in `problems/`. Both were produced with `pnpm generate` and then
lightly edited by hand:

| Problem                    | Language   | Difficulty | Duration |
| -------------------------- | ---------- | ---------- | -------- |
| `subscription-billing-ts`  | TypeScript | medium     | 60 min   |
| `expense-claims-py`        | Python     | medium     | 60 min   |

> **Spoiler warning:** each problem's `hidden/` folder holds the solution patch, the hidden
> tests and the interviewer notes, and `problem.yaml` lists the bugs. If you want to practise
> on a problem, don't browse those files. Generated problems go to `data/problems/`, outside
> the tracked tree, for the same reason.

### Generate a problem from a job offer (URL or text)

This is the main way to get new problems: practise on the kind of product the company you're
applying to actually builds. The input can be:

- **the URL of a job offer** (careers page, job board), or
- **any text you paste**: a copied job description, a LinkedIn post, a recruiter's email, a
  few lines about the company and the role. Pasting the text is also the fallback when a job
  board blocks automated access.

In the UI: paste the URL or the text in the box on the Problems page (or open **New
problem** in the left bar), check the language (TypeScript or Python), difficulty and duration,
then **Generate**. The job runs on the server, so you can close the tab; progress streams into
the page without revealing the bugs, and a run takes several minutes. The result is saved to
`data/problems/<slug>/` only if it passes validation.

From the command line:

```sh
pnpm generate --offer https://example.com/jobs/123
pnpm generate --offer ./offer.txt --language python --difficulty hard --duration 60 --rounds 4
```

`--offer` takes a URL or a path to a text file holding the pasted offer. The generator fetches
the offer (for a URL) and a few public pages about the company (with SSRF protection), so it
needs network access.

### Validate a problem

```sh
pnpm validate problems/subscription-billing-ts   # a folder or a problem id
pnpm validate --all                              # every seed and generated problem
pnpm validate expense-claims-py --verbose        # with the Docker output
```

Validation builds the image, checks that at least one visible test fails on the pristine
workspace, applies `hidden/solution.patch`, then checks that all visible and hidden tests
pass. Containers run offline and are removed afterwards.

### Problem format

A problem is a folder with `problem.yaml` (manifest), `brief.md` (what the candidate sees),
`workspace/` (the starting code, also the Docker build context), an optional `Dockerfile`, and
`hidden/` (`tests/`, `solution.patch`, `notes.md`). The details and how to write one by hand:
[`docs/PROBLEMS.md`](docs/PROBLEMS.md).

## Development

| Command             | What it does                                                         |
| ------------------- | -------------------------------------------------------------------- |
| `pnpm dev`          | Web and API servers in watch mode                                    |
| `pnpm typecheck`    | `tsc --noEmit` in every package                                      |
| `pnpm lint`         | ESLint                                                               |
| `pnpm test`         | Vitest unit tests (web, server, shared)                              |
| `pnpm test:docker`  | Integration tests against a real Docker daemon (slow, builds images) |
| `pnpm format`       | Prettier (`pnpm format:check` to only check)                         |
| `pnpm validate`     | Validate problems in Docker                                          |
| `pnpm generate`     | Generate a problem from a job offer                                  |

There is no production build: CodeSpar is a single-user tool and runs from the dev servers,
also in Docker (`Dockerfile`, `compose.yaml` and `docker/` at the repository root; design notes
in [`docs/SPEC.md`](docs/SPEC.md) §4 "Running in Docker"). With Docker, the CLI commands run
in the container as the owner of `data/`, for example
`docker compose exec codespar as-data-owner pnpm validate --all`.

### Contributing

Issues and pull requests are welcome. Before opening a PR:

1. Read [`docs/SPEC.md`](docs/SPEC.md) and [`AGENTS.md`](AGENTS.md) (the rules for coding
   agents apply to humans too), and update the spec when you change behaviour.
2. Run `pnpm typecheck`, `pnpm lint` and `pnpm test`, plus `pnpm test:docker` if you touched
   sessions, problems or the runner.
3. Never commit `data/`, API keys or a problem solution in an issue or a PR description.
4. Anything that touches the hidden-data boundary (what reaches the browser or the agent)
   needs a test.

## License

[MIT](LICENSE) © 2026 Simon Haïoun-Viet
