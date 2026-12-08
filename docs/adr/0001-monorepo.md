# ADR-0001: Monorepo con Yarn workspaces

- Estado: Aceptado (implementado en el PR #14)
- Fecha: 2026-12-07
- Relacionados: ADR-0002, ADR-0004

## Contexto

El modo multijugador agrega un servidor. El servidor y el frontend tienen que compartir las reglas del juego y los tipos del protocolo; si viven separados, se desincronizan sin que ningún test lo detecte.

## Opciones consideradas

1. **Monorepo con workspaces** (`apps/web`, `apps/server`, `packages/game`).
   - A favor: una sola fuente de reglas y tipos; un PR por feature; un solo `verify`.
   - En contra: reestructura inicial; el Dockerfile del servidor debe incluir el paquete compartido.
2. **Dos repos.**
   - A favor: no toca lo que ya funciona.
   - En contra: reglas duplicadas o publicadas como paquete versionado; PRs coordinados.
3. **Servidor dentro del repo actual, sin workspaces.**
   - En contra: dependencias y `tsconfig` mezclados; termina migrando a la opción 1.

## Decisión

Opción 1, dentro del repo existente (`github.com/yasskate/memory_game`), con Yarn 1 workspaces (`apps/*`, `packages/*`). El frontend se movió con `git mv` a `apps/web`, conservando el historial. `tsconfig.base.json` en la raíz concentra las opciones compartidas.

## Consecuencias

- `yarn verify` en la raíz corre tests y builds de todos los workspaces.
- Vercel usa *Root Directory* `apps/web` con *Include files outside the root directory* activado.
- Railway debe filtrar los redeploys por rutas (ADR-0016).
