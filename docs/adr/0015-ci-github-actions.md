# ADR-0015: Integración continua con GitHub Actions

- Estado: Propuesto
- Fecha: 2026-12-08
- Revisado: 2026-12-08 (revisión externa, hallazgos R18, R26, R27)
- Relacionados: ADR-0001, ADR-0002, ADR-0014, ADR-0016

## Contexto

Hoy la única verificación automática es el build de Vercel, que solo compila `apps/web`. Los tests de `packages/game`, los del servidor, sus migraciones y su Dockerfile no se ejecutan en ningún PR. Railway desplegaría código del servidor sin pasar por tests.

## Opciones consideradas

1. **GitHub Actions (elegida).**
   - A favor: integrado al repo y sin servicios nuevos; los *service containers* dan un Postgres real; Railway puede esperar sus resultados antes de desplegar.
   - En contra: los minutos son limitados en repos privados (en los públicos es gratis).
2. **Solo `pnpm verify` local.**
   - A favor: no cuesta nada.
   - En contra: depende de la memoria de cada quien, y no protege a `main` ni al deploy.
3. **Tests dentro del build de Railway.**
   - A favor: no requiere configuración extra.
   - En contra: los fallos se ven tarde y no hay un Postgres de pruebas en el build.

## Decisión

Un workflow `.github/workflows/ci.yml` que corre en `pull_request` y en `push` a `main` (y a `production`, ADR-0016), con `concurrency` por rama que cancela las ejecuciones superadas. Tiene tres jobs:

1. **`verify`**
   - `actions/checkout`.
   - `actions/setup-node` con `node-version-file: .tool-versions` y caché de pnpm.
   - `corepack enable`, `pnpm install --frozen-lockfile` y `pnpm verify` (tests y builds de todos los workspaces).
2. **`server-integration`**
   - Service container de Postgres, con la misma versión mayor que el de Railway (ADR-0006), y `DATABASE_URL` apuntando a él.
   - **Prueba de actualización de migraciones:** aplica las migraciones de `main` y después las de la rama, sobre la misma base, para comprobar que se pueden aplicar en orden sobre datos existentes.
   - Corre los tests de integración del servidor (Socket.IO y Postgres reales), incluidos los *fixtures* de la versión N-1 del protocolo (ADR-0014).
3. **`docker`**
   - `docker build -f apps/server/Dockerfile .` sin publicar la imagen.
   - **Ejecuta la imagen final** contra un Postgres efímero: corre `migrate` y comprueba que termina bien; arranca el servidor y espera `200` en `/health`; corre `cleanup` y comprueba que sale con código 0 y cierra sus conexiones. Así se detectan dependencias que el bundle no empaquetó bien (ADR-0006).

Además:

- **Protección de rama en `main`:** exige que los tres checks pasen antes del merge. Se configura con `gh api` una vez que el usuario lo apruebe.
- **Railway, "Wait for CI":** se activa en el servicio `server` de cada entorno. Según su documentación, los deploys nuevos quedan en estado `WAITING` hasta que terminan todos los *check suites* de GitHub Actions del commit. Evalúa la conclusión de cada workflow, no de cada job, e ignora los checks de otras apps de GitHub. Requiere tener un workflow en el repo y aceptar los permisos actualizados de la app de GitHub de Railway.
- **Secretos:** la CI no necesita ninguno; el Postgres es efímero y las credenciales de prueba van en el propio workflow.

## Consecuencias

- Positivas: ningún cambio llega a `main` ni a Railway sin pasar tests, migraciones y build de la imagen; el Dockerfile se verifica en cada PR.
- Negativas: cada PR tarda unos minutos más; los tests de integración necesitan cuidado para no ser inestables (*flaky*).
- Pendiente: crear el workflow junto con el esqueleto del servidor (PR #16); aplicar la protección de rama tras la aprobación del usuario; activar "Wait for CI" al crear los servicios en Railway (ADR-0016).
- A confirmar: si el plan de GitHub del repo (público o privado) cubre los minutos esperados.
