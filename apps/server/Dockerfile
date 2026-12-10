# syntax=docker/dockerfile:1
# Build context: the repo root (docker build -f apps/server/Dockerfile .). ADR-0006.

FROM node:24.11-alpine AS build
RUN corepack enable
WORKDIR /repo

# Manifests first, so dependency layers are cached until they change. pnpm needs every
# workspace manifest to match the lockfile, but only installs the server and its dependencies.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/game/package.json packages/game/
RUN pnpm install --frozen-lockfile --filter @memory-game/server...

COPY tsconfig.base.json ./
COPY packages/game packages/game
COPY apps/server apps/server
RUN pnpm --filter @memory-game/server build

# The bundle already contains every dependency, so the runtime image has no node_modules.
FROM node:24.11-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/server/dist ./dist
COPY --from=build --chown=node:node /repo/apps/server/drizzle ./drizzle
USER node
EXPOSE 3000
# The same image runs the server (default), migrations (node dist/migrate.js) and the cleanup cron (node dist/cleanup.js).
CMD ["node", "dist/index.js"]
