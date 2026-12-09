# mock-coding

Entraînement aux live coding « avec agent » : un petit projet buggé + une feature à ajouter,
une interface type IDE (fichiers · éditeur · agent · terminal), un coach LLM qui observe et
donne des indices sans spoiler, un débrief noté à la fin, et un générateur de problèmes à
partir d'une offre d'emploi.

Spec : [`docs/SPEC.md`](docs/SPEC.md) · règles agents : [`AGENTS.md`](AGENTS.md).

URL prévue (Pi, via Launchpad) : https://mock-coding.lab.simon-hv.dev

## Structure

| Dossier           | Contenu                                                                 |
| ----------------- | ----------------------------------------------------------------------- |
| `apps/web`        | Vite + React + Tailwind : le shell IDE (react-resizable-panels, Monaco) |
| `apps/server`     | Fastify + `@fastify/websocket` : API `/api/*`, sockets `/ws/*`          |
| `packages/shared` | Schémas zod + types partagés web/serveur                                |

## Lancer en local

Prérequis : Node ≥ 22, pnpm 9 (`corepack enable`).

```sh
pnpm install
pnpm dev            # web http://localhost:31411 · server 127.0.0.1:31412
```

Ports surchargeables : `WEB_PORT=31421 SERVER_PORT=31422 pnpm dev` (à utiliser dans les
worktrees kanban : 31411/31412 sont ceux du checkout principal lancé par Launchpad).

- Le serveur Vite écoute sur `0.0.0.0` et accepte l'hôte `mock-coding.lab.simon-hv.dev`.
- Il proxifie `/api` et `/ws` vers le serveur Fastify (une seule origine côté navigateur) ;
  le serveur n'écoute que sur `127.0.0.1` (`SERVER_HOST` pour changer).
- Santé : `curl localhost:31411/api/health`.

## Scripts

| Commande         | Effet                                        |
| ---------------- | -------------------------------------------- |
| `pnpm dev`       | web + serveur en watch (concurrently)        |
| `pnpm typecheck` | `tsc --noEmit` dans chaque package           |
| `pnpm lint`      | ESLint (flat config, `eslint.config.js`)     |
| `pnpm test`      | Vitest (projets `web`, `server`, `shared`)   |
| `pnpm format`    | Prettier (`pnpm format:check` pour vérifier) |

Pas de build de prod sur le Pi (voir `AGENTS.md`).
