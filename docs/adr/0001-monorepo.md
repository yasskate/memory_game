# ADR-0001: Monorepo con pnpm workspaces

- Estado: Aceptado
- Fecha: 2026-12-07
- Revisado: 2026-12-09 (el gestor de paquetes pasa de Yarn 1 a pnpm)
- Relacionados: ADR-0002, ADR-0004, ADR-0006, ADR-0015, ADR-0016

## Contexto

El modo multijugador agrega un servidor. El servidor y el frontend tienen que compartir las reglas del juego y los tipos del protocolo; si viven separados, se desincronizan sin que ningún test lo detecte.

La reestructura en monorepo se implementó con Yarn 1 workspaces (PR #14). Yarn 1 está en modo mantenimiento: funciona, pero ya no recibe mejoras.

## Opciones consideradas

**Estructura**

1. **Monorepo con workspaces** (`apps/web`, `apps/server`, `packages/game`).
   - A favor: una sola fuente de reglas y tipos; un PR por feature; un solo `verify`.
   - En contra: reestructura inicial; el Dockerfile del servidor debe incluir el paquete compartido.
2. **Dos repos.**
   - En contra: reglas duplicadas o publicadas como paquete versionado; PRs coordinados.
3. **Servidor dentro del repo actual, sin workspaces.**
   - En contra: dependencias y `tsconfig` mezclados; termina migrando a la opción 1.

**Gestor de paquetes**

1. **Yarn 1**: funciona y no hay que cambiar nada, pero está congelado.
2. **pnpm**: instala más rápido; es estricto (un paquete solo puede importar lo que declara); tiene el protocolo `workspace:` para depender de otros paquetes del repo; puede instalar solo un workspace y sus dependencias (útil en Docker y CI). Es el estándar actual en monorepos.
3. **Yarn 4**: moderno, pero cambia bastante la forma de trabajar (sin `node_modules` por defecto) para poco beneficio aquí.

## Decisión

- **Estructura**: monorepo dentro del repo existente (`github.com/yasskate/memory_game`), con `apps/*` y `packages/*`. El frontend se movió con `git mv` a `apps/web`, conservando el historial. `tsconfig.base.json` en la raíz concentra las opciones compartidas.
- **Gestor de paquetes**: **pnpm**.
  - `pnpm-workspace.yaml` declara `apps/*` y `packages/*`.
  - Las dependencias internas usan `workspace:*` (por ejemplo, `"@memory-game/game": "workspace:*"`).
  - La versión se fija en `packageManager` del `package.json` raíz y se activa con Corepack.
  - Se usa la versión estable más reciente que soporten Vercel y Railway; se confirma en el PR de migración.
  - `pnpm-lock.yaml` reemplaza a `yarn.lock`, y las instalaciones en CI y Docker usan `--frozen-lockfile`. Versión elegida en la migración: **pnpm 10** (la última 10.x), porque Vercel solo documenta soporte automático hasta pnpm 10; se sube a 11 o 12 cuando Vercel lo soporte oficialmente.
- **Migración**: un PR propio, sin cambios de comportamiento, **antes de retomar la fase 3** (PR #16). Incluye:
  - scripts raíz con `pnpm -r`;
  - actualizar `CLAUDE.md`, `AGENTS.md` y el README;
  - comprobar el build en Vercel.

## Consecuencias

- `pnpm verify` en la raíz corre tests y builds de todos los workspaces.
- Vercel usa *Root Directory* `apps/web` con *Include files outside the root directory* activado, y detecta pnpm por el lockfile. Hay que confirmar que respeta la versión de `packageManager`.
- El Dockerfile del servidor instala solo `@memory-game/server` y sus dependencias (`pnpm install --frozen-lockfile --filter @memory-game/server...`), sin necesitar el `package.json` de la web.
- Al ser estricto, pnpm puede revelar imports de paquetes no declarados; se corrigen en el PR de migración.
- Railway filtra los redeploys por rutas, incluidas `pnpm-lock.yaml` y `pnpm-workspace.yaml` (ADR-0016).
