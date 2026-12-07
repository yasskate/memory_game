# Memory Game

## Working agreement

- Use Node 22.13.0 through asdf (`.tool-versions`) and Yarn 1.22.22.
- This is a Yarn workspaces monorepo: `apps/web` is the game frontend and `packages/game` the pure game rules shared with the future server. Install from the repo root.
- Run `yarn verify` from the root before handing off a change; it runs every workspace's tests and build. `yarn test` is non-interactive; use `yarn workspace @memory-game/web test:watch` while developing.
- Vercel deploys the static Vite output from `apps/web/dist` (project Root Directory: `apps/web`). Keep `engines.node` in both the root and `apps/web` `package.json` aligned with `.tool-versions`.
- Multiplayer work follows `docs/specs/multiplayer.md` and `docs/architecture/multiplayer.md`.

## Project map

- `packages/game/src/` contains the deterministic solo and two-player state machines, the deck, the Socket.IO protocol types, and their unit tests. Keep it pure: no timers, mutable state, or browser APIs.

The rest is relative to `apps/web`:

- `src/hooks/useGame.ts` owns the mismatch timeout and must clean it up on reset or unmount.
- `src/components/` renders the game. Keep card controls keyboard-accessible and preserve visible focus styles.
- `src/styles/` contains styled-components. Below 48rem the board uses four columns at every difficulty, with cards scaling to the viewport; keep cards at least 44px wide on a 320px screen. Wider screens: easy and medium use six columns from 48rem, and hard uses eight from 64rem.
- `src/utils/progressStorage.ts` is the only code that touches `localStorage`. It must tolerate blocked storage and corrupted data.
- Card faces are 250 x 324 WebP files in `src/assets/cards/`; each numbered file must also be listed in `CARD_FACE_IDS` (`packages/game/src/cards.ts`); a test enforces it. `design/cards/` holds the tooling that builds new faces from high-resolution masters.

## Change expectations

- Add or adjust reducer tests in `packages/game` for every game-rule change, including mismatches, turns, new games, difficulty changes, best results, winning, draw, and forfeit states.
- Do not introduce global state for game state unless it is required by a user-facing feature.
- Avoid a visual redesign unless it is explicitly in scope; responsive and accessibility improvements are expected.
