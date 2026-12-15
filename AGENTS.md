# Memo Clash

## Working agreement

- Use Node 24.11.1 through asdf (`.tool-versions`) and pnpm 10 through Corepack (`corepack enable` once; the version is pinned in `packageManager`).
- This is a pnpm workspaces monorepo (`pnpm-workspace.yaml`): `apps/web` is the game frontend and `packages/game` the pure game rules shared with the future server. Install from the repo root with `pnpm install`. Internal dependencies use `workspace:*`; pnpm is strict, so every import must be declared in that package's `package.json`.
- Run `pnpm verify` from the root before handing off a change; it runs every workspace's tests and build. `pnpm test` is non-interactive; use `pnpm --filter @memory-game/web test:watch` while developing.
- Architecture decisions live in `docs/adr/`; follow them, and record a new ADR when a decision changes.
- The development process (spec → plan by Codex `gpt-6.1-terra` → Sonnet engineers → Codex `$code-review` rounds → squash merge) is in `docs/process/development-process.md`; implementation plans live in `docs/plans/`.
- Vercel deploys the static Vite output from `apps/web/dist` (project Root Directory: `apps/web`). Keep `engines.node` in both the root and `apps/web` `package.json` aligned with `.tool-versions`.
- Multiplayer work follows `docs/specs/multiplayer.md` and `docs/architecture/multiplayer.md`.

## Project map

- `packages/game/src/` contains the deterministic solo and two-player state machines, the deck, the Socket.IO protocol types, and their unit tests. Keep it pure: no timers, mutable state, or browser APIs.

- `apps/server/` is the multiplayer server: Fastify, Drizzle + Postgres (`src/db/schema.ts`, migrations in `drizzle/`, additive only), and a tsup bundle shipped as the Docker image in `apps/server/Dockerfile`. `docker compose up -d server` runs it locally with Postgres. Unit tests run in `pnpm verify`; `*.integration.test.ts` run in CI and locally with `pnpm test:integration` from the root (a throwaway Postgres; never point them at a database you care about, they empty tables). `GET /health` returns the deployed commit as `version` (from `RAILWAY_GIT_COMMIT_SHA`, required on Railway), and the web build publishes it as `version.json` (from `VERCEL_GIT_COMMIT_SHA`). `.railway/railway.ts` declares the Railway services (`server`, `cleanup`) for staging and production; Postgres is adopted as is. Preview with `railway config plan --environment <name>` (needs Railway CLI 5.42.1+). Never `railway config apply` without the owner's explicit approval of the exact plan; custom domains and the spending alert are dashboard-only.

The rest is relative to `apps/web`:

- `src/hooks/useGame.ts` owns the mismatch timeout and the game clock (`elapsedSeconds`, `turnFeedback`) and must clean up their timers and listeners on reset or unmount; the clock reads `performance.now()` and never touches `packages/game`.
- `src/components/` renders the game. Keep card controls keyboard-accessible and preserve visible focus styles.
- `src/styles/` contains styled-components. Below 48rem the board uses four columns at every difficulty, with cards scaling to the viewport; keep cards at least 44px wide on a 320px screen. Wider screens: easy and medium use six columns from 48rem, and hard uses eight from 64rem.
- `src/utils/progressStorage.ts` is the only code that touches `localStorage`. It must tolerate blocked storage and corrupted data.
- Card faces are 250 x 324 WebP files in `src/assets/cards/`; each numbered file must also be listed in `CARD_FACE_IDS` (`packages/game/src/cards.ts`); a test enforces it. `design/cards/` holds the tooling that builds new faces from high-resolution masters.

## Change expectations

- Add or adjust reducer tests in `packages/game` for every game-rule change, including mismatches, turns, new games, difficulty changes, best results, winning, draw, and forfeit states.
- Do not introduce global state for game state unless it is required by a user-facing feature.
- Follow the approved design system (`docs/design/design-system.md`, values in `apps/web/src/styles/tokens.ts`); do not hardcode values that exist as tokens. Responsive and accessibility improvements are expected.
