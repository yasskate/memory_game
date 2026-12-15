# Memo Clash

Un juego de memoria (memorama) hecho con React, TypeScript y Vite. Encuentra todas las parejas con el menor número de movimientos.

Hay tres niveles: fácil (8 parejas), medio (12) y difícil (16). Cada partida elige animales al azar entre las 16 cartas disponibles. El juego recuerda en el navegador el último nivel elegido y tu mejor partida de cada nivel, y al ganar muestra tus movimientos junto a tu récord.

La interfaz está disponible en español e inglés; usa el selector de idioma en la parte superior del juego.

## Requisitos

- Node `24.11.1` (gestionado por asdf en `.tool-versions`)
- pnpm 10 mediante Corepack (ejecuta `corepack enable` una vez; la versión exacta está en `packageManager`)

## Estructura

Monorepo con pnpm workspaces:

- `apps/web/`: el juego (Vite + React), desplegado en Vercel.
- `packages/game/`: reglas puras del juego (solitario y dos jugadores), compartidas por la web y el servidor.
- `apps/server/`: servidor multijugador (Fastify, Postgres con Drizzle), en construcción. `docker compose up -d server` lo levanta en local con Postgres.
- `docs/`: especificación, arquitectura y decisiones (`docs/adr/`) del modo multijugador, en desarrollo.

## Desarrollo

Desde la raíz del repo:

```bash
pnpm install
pnpm dev
```

## Calidad

```bash
pnpm test     # pruebas de todos los workspaces
pnpm build    # compilación de todos los workspaces
pnpm verify   # pruebas + compilación
pnpm --filter @memory-game/web test:watch
pnpm --filter @memory-game/web test:coverage
```

## Arquitectura del juego (`apps/web`)

- Las reglas viven en `packages/game` (reducer puro, niveles de dificultad, creación/barajado de cartas, con tests); la web solo asocia cada `pairId` a su imagen.
- `src/hooks/useGame.ts`: coordina el retraso de cartas no emparejadas, limpia el temporizador al reiniciar y guarda el progreso.
- `src/utils/progressStorage.ts`: lee y guarda en `localStorage` el nivel y los récords, tolerando datos corruptos o almacenamiento bloqueado.
- `src/components/`: UI accesible del tablero y los controles.
- `src/styles/`: estilos responsive basados en los tokens del sistema de diseño (`tokens.ts`, ver `docs/design/design-system.md`); las fuentes se sirven desde el propio sitio. Bajo 48rem, cuatro columnas en todos los niveles; desde 48rem, seis en fácil y medio; difícil sigue en cuatro hasta 64rem y pasa a ocho desde ahí.
- `src/assets/cards/`: caras de las cartas en WebP de 250 × 324; al agregar una, también se agrega su número a `CARD_FACE_IDS` en `packages/game/src/cards.ts`. `design/cards/` contiene la herramienta para generar cartas nuevas.

## Deploy en Vercel

El proyecto de Vercel usa `apps/web` como *Root Directory*. Vercel detecta Vite y pnpm (por `pnpm-lock.yaml`), instala desde la raíz y sirve `apps/web/dist`. El proyecto fija Node 24 mediante `engines` para que el entorno remoto coincida con el local.

## Publicar y volver atrás (releases)

Manual operativo completo (entornos, secretos, rulesets, rollback, Railway): [`docs/operations/manual.md`](docs/operations/manual.md).

Producción se publica con un tag semver estricto (`vX.Y.Z`) sobre un commit de `main` con la CI en verde:

```bash
git tag v0.1.0 <commit-de-main> && git push origin v0.1.0
```

`.github/workflows/release.yml` valida el tag, la CI de ese commit y que staging sirva contenido equivalente (mismas rutas vigiladas de servidor y web), y solo entonces mueve la rama `production` con una llave de despliegue (secreto `PRODUCTION_DEPLOY_KEY`) y crea el GitHub Release. Para volver atrás, ejecuta el workflow a mano (Actions, Release, Run workflow, rama `main`) con un tag anterior. Las migraciones aditivas no se revierten. Si el workflow falla después de mover la rama, el resumen del job lo indica: vuelve a ejecutarlo (no repite la promoción, solo termina el release). Las pruebas de los scripts: `pnpm test:release`.

Si `production` ya está en el tag pero falta el Release, la nueva ejecución vuelve a comprobar staging. Si staging ya cambió, falla cerrado: no crees el Release a mano, vuelve a ejecutar el workflow cuando staging sirva contenido equivalente al tag (espera a que despierte o se redespliegue). El Release solo se crea si esa ejecución comprobó staging con éxito. Un rollback nunca crea Release.

Notas: la lógica del release siempre se ejecuta desde `main` (el tag solo aporta datos); el secreto vive en el Environment `production-release`; un tag de release debe apuntar a un commit que ya contenga este workflow (así que `v0.1.0` va en un commit posterior a este PR). La cola usa `concurrency.queue: max`; aun así, tras encolar un rollback revisa la lista de Actions. Operación del propietario sobre los tags `v*` (ruleset): solo administradores pueden crearlos y **nadie puede actualizarlos ni borrarlos** (los tags son inmutables), porque en un push de tag GitHub ejecuta el YAML del commit etiquetado. Ensayo: como actor sin *bypass*, intenta mover y borrar un tag `v*` y comprueba que se rechaza. La comprobación del tag remoto antes de crear el Release es solo una defensa adicional.
