# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

AGENTS.md holds the project's working agreement; the essentials are repeated here. Before orchestrating work, read `docs/process/development-process.md` (roles, planning with Codex `gpt-6.1-terra`, review rounds, merge authorization).

## Environment

- Node 24.11.1 via asdf (`.tool-versions`), pnpm 10 via Corepack: run `corepack enable` once (with asdf, then `asdf reshim nodejs`). The exact version is pinned in the root `packageManager`.
- pnpm workspaces monorepo (`pnpm-workspace.yaml`; internal dependencies use `workspace:*`, and pnpm is strict, so every import must be declared in its package): `apps/web` is the game frontend (`@memory-game/web`) and `packages/game` holds the pure game rules (`@memory-game/game`), consumed as TypeScript source. Shared compiler options live in `tsconfig.base.json`. Install and run `verify` from the repo root. `apps/server` (`@memory-game/server`) is the multiplayer server (Fastify, Drizzle + Postgres, bundled with tsup into a Docker image), being built in phases per `docs/architecture/multiplayer.md`; multiplayer behavior is specified in `docs/specs/multiplayer.md`, and every architecture decision is recorded in `docs/adr/` (follow them; a changed decision gets a new ADR).
- Keep `engines.node` in the root and `apps/web` `package.json` aligned with `.tool-versions`; Vercel uses it to pick the Node version.
- `VITE_API_URL` (optional, read in `apps/web/src/config.ts`) is the API base URL; without it the web is solo only. The app opens on the home (Solo, 1 vs 1 challenge, Rooms); the challenge card is active only with `VITE_API_URL` and `GET /api/features` answering `versus: true`, and solo never depends on the API. `App.tsx` takes injectable `services` (`src/services.ts`); routing is a history-API hook (`src/routing/route.ts`) and `apps/web/vercel.json` rewrites `/r/:code` to the SPA. The room screen is `components/versus/VersusRoom`, which renders whatever `room:state` says through `useVersusGame` (a finished room without a board shows only its result). The identity, matches and socket clients (`identity/identityClient.ts`, `versus/matchesClient.ts`, `versus/socketClient.ts`) run unchanged against the real server in `apps/server/src/clients.integration.test.ts` (cookie-aware fetch; that file is excluded from the server's `tsc` because it imports web code), and `apps/server/src/e2e.integration.test.ts` runs the whole flow from the server side; `useVersusGame`'s React behaviour is covered by the web's own tests with a fake socket. The server's realtime layer lives in `apps/server/src/socket/` (admission, leases, `match.ts` for the game loop and rematch, `realtime.ts` for the transport); `VERSUS_ENABLED` is declared `true` for staging and `false` for production in `.railway/railway.ts`, and opening an environment follows `docs/operations/manual.md` ("Activación por entorno").
- Vercel deploys the static Vite output from `apps/web/dist`; the Vercel project's Root Directory is `apps/web`.

## Commands

Operations (environments, secrets, rulesets, releases, rollback, Railway): `docs/operations/manual.md`.

From the repo root:

```bash
pnpm dev                 # Vite dev server for apps/web
pnpm test                # every workspace's tests (non-interactive)
pnpm build               # every workspace's build
pnpm verify              # test + build in every workspace; run before handing off any change
pnpm test:release        # unit tests of scripts/release (node:test, no dependencies; also run in CI)
```

Frontend-only commands (`pnpm --filter @memory-game/web <script>`, or run from `apps/web`):

```bash
pnpm --filter @memory-game/web test:watch     # vitest watch mode
pnpm --filter @memory-game/web test:coverage  # coverage via @vitest/coverage-v8
```

Run a single test file or test by name (from the workspace that owns it):

```bash
pnpm vitest run src/gameReducer.test.ts     # from packages/game
pnpm vitest run -t "mismatch"
```

Server commands (`pnpm --filter @memory-game/server <script>`):

```bash
docker compose up -d --build server   # Postgres + migrations + server on :3000 (POSTGRES_PORT=5433 if 5432 is taken)
pnpm --filter @memory-game/server dev               # tsx watch; reads apps/server/.env (see .env.example)
pnpm --filter @memory-game/server db:generate       # new migration from src/db/schema.ts (additive only: ADR-0006)
pnpm --filter @memory-game/server db:migrate
pnpm test:integration   # from the root: throwaway Postgres in an isolated compose project (tests empty tables)
```

`test` runs unit tests only; `*.integration.test.ts` need a migrated Postgres and run in CI (`.github/workflows/ci.yml`). The server image's three entry points are `dist/index.js` (server), `dist/migrate.js` and `dist/cleanup.js`. Never log raw URLs, emails, cookies, tokens or invite codes (`src/logging.ts`, ADR-0018). `GET /health` returns the deployed commit as `version` (from `RAILWAY_GIT_COMMIT_SHA`, required on Railway); the web build publishes `version.json` (from `VERCEL_GIT_COMMIT_SHA`). `.railway/railway.ts` declares the Railway services (`server`, `cleanup`) for staging and production; Postgres is adopted as is. Preview with `railway config plan --environment <name>` (needs Railway CLI 5.42.1+). Never `railway config apply` without the owner's explicit approval of the exact plan; custom domains and the spending alert are dashboard-only.

`.github/workflows/release.yml` publishes by tag `vX.Y.Z` (and rolls back via manual dispatch with an earlier tag) by moving `production` with the `PRODUCTION_DEPLOY_KEY` deploy key; its checks live in `scripts/release/` and read the server watch paths from `.railway/railway.ts` (`WATCH_PATHS`, keep it a plain string array). Release logic always runs from `main` (checkout `ref: main`); the secret is in the `production-release` Environment; `concurrency.queue: max` keeps queued runs, still check the Actions list after queuing a rollback. A release tag must point at a commit that already contains the workflow. The `v*` tag ruleset (owner operation) must restrict creation to admins and block update and deletion of existing tags; rehearse it as a non-bypass actor (moving or deleting a `v*` tag must be rejected). A noop promotion (production already at the tag) still checks staging unless the Release exists; a Release is only created by a run whose staging check passed; if staging drifted, never create it by hand, re-run the workflow once staging is equivalent. Never move `production` by hand.

There is no lint script; `tsc` (in `build`) is the static check. Tests run in jsdom with Testing Library; `apps/web/src/test/setup.ts` registers jest-dom matchers, cleanup, and the dialog polyfill.

## Architecture

The game is a small state machine split across three layers:

1. **`packages/game/src/` (pure core, shared with the future server).** `gameReducer` handles `select-card`, `resolve-mismatch`, and `new-game` actions over `GameState`. Status flows `playing` → `resolving` (two face-up cards that don't match) → back to `playing`, or → `won` once every card is matched. A move is counted when the second card of a pair is flipped. On a win the reducer updates `bestMoves` for the current difficulty and sets `isNewRecord`. `new-game` carries its own deck, so the reducer never calls `Math.random`. `difficulty.ts` maps easy/medium/hard to 8/12/16 pairs (default medium). `deck.ts` picks that many random faces from `CARD_FACE_IDS` (`cards.ts`) and shuffles two cards per face; `createDeck`/`shuffle` accept injectable faces and `random` so tests are deterministic. Cards carry only a `pairId`; the web app maps it to an image. `versus.ts` holds the two-player rules (`versusReducer`: a match keeps the turn, a mismatch passes it after `resolve-mismatch`, most pairs wins, equal pairs is a draw, `forfeit` gives the win to the opponent) and `toBoardView`, which hides the `pairId` of face-down cards. `protocol.ts` types the Socket.IO events and `timing.ts` the shared delays. Keep everything pure: no timers, mutable state, or browser APIs (its tsconfig has no DOM types).

Paths in layers 2 and 3 are relative to `apps/web`.
2. **`src/hooks/useGame.ts` (side effects).** Wraps the game reducer (inside a hook-level reducer that also tracks the clock and `turnFeedback`, outside `GameState`), seeds it from `localStorage` through `src/utils/progressStorage.ts`, and saves difficulty and best results whenever they change (clock updates never write). It owns two timers. The mismatch timeout: when status becomes `resolving`, it dispatches `resolve-mismatch` after a delay; the effect cleanup must clear it on a new game or unmount. The game clock: `elapsedSeconds` starts at the first valid flip (one the reducer accepts), is computed from `performance.now()` deltas (an interval and a `visibilitychange` listener only refresh the display; hidden-tab time counts), freezes at the winning flip, and resets on restart or a real difficulty change; its interval and listener are cleaned up on reset, win and unmount. `turnFeedback` is `initial` before the first flip, `none` after a first flip (and when won), and `match`/`mismatch` after a valid second flip. `formatElapsed` (`src/utils/`) renders `m:ss`. It also builds decks for `restart` and `changeDifficulty`.
3. **UI.** `App.tsx` consumes `useGame`, holds the current language in local state, and syncs `document.lang`, title, and meta description. Components in `src/components/` receive all strings as props from `src/i18n/translations.ts` (Spanish `es` is the default, English `en`); they don't read translations themselves. Board disables cards while status is `resolving` and sets `data-difficulty` so the grid can change columns. `WinDialog` is a native `<dialog>` opened with `showModal()` on a win; jsdom lacks `showModal`, so `src/test/setup.ts` polyfills it and clears `localStorage` after each test.

`design/cards/` is a separate npm package (only `sharp`) that turns high-resolution masters into the game's 250 x 324 WebP card faces. The masters are gitignored and live only on the author's machine.

Game state stays local to `useGame`; don't introduce global state (context/stores) unless a user-facing feature requires it.

## Change expectations

- Paths in this section are relative to `apps/web` unless they say otherwise.
- Every game-rule change needs reducer tests in `packages/game/src/gameReducer.test.ts` (solo) or `packages/game/src/versus.test.ts` (two players), covering mismatches, turns, new games, difficulty changes, best results, winning, draw, and forfeit states.
- Only `src/utils/progressStorage.ts` touches `localStorage`; keep it tolerant of blocked storage and corrupted data.
- New UI strings must be added to both languages in `translations.ts` (the `TranslationStrings` interface enforces this).
- Card controls must stay keyboard-accessible with visible focus styles.
- Styles live in `src/styles/` as styled-components. Below 48rem the board is four columns at every difficulty; keep cards at least 44px wide on a 320px screen. Wider screens: easy and medium use six columns from 48rem, hard eight from 64rem.
- New card faces go in `src/assets/cards/` as numbered 250 x 324 WebP files, and their number must be added to `CARD_FACE_IDS` in `packages/game/src/cards.ts` (the server deals from that list); `src/utils/images.test.ts` fails when the two disagree.
- The visual design follows `docs/design/design-system.md` ("Noche ártica"); its values live in `src/styles/tokens.ts` and shared button/segmented-control styles in `src/styles/controls.ts`. Components use those tokens and never hardcode a color, size or duration that exists there. Changes to the design system are agreed with the user and recorded in that document. Fonts (Bricolage Grotesque 600/800, Inter 400/500/600) are self-hosted through `@fontsource` latin CSS imports in `src/main.tsx`; no third-party font requests.

## Upgrading the local Postgres volume

Compose now uses Postgres 18 with the named volume `db-data-pg18`. Local data from an old Postgres 17 `db-data` volume is not migrated: dev data is disposable, so there is nothing to preserve. The old volume stays untouched until you remove it:

1. Find this checkout's old volume (Compose prefixes names with the project name, by default the directory name): `docker volume ls --filter label=com.docker.compose.project=<project> --filter label=com.docker.compose.volume=db-data`. Get `<project>` from `docker compose config --format json | jq -r .name`.
2. Verify that name, then `docker volume rm <old-volume>`.
