# ADR-0016: Entornos: staging y producción

- Estado: Propuesto
- Fecha: 2026-12-08
- Revisado: 2026-12-08 (revisión externa, hallazgos R28, R29)
- Relacionados: ADR-0002, ADR-0010, ADR-0014, ADR-0015, ADR-0017, ADR-0019

## Contexto

Hoy solo existe producción: Vercel publica `main` en el dominio principal. Con servidor y base de datos, probar migraciones, auth y partidas reales directamente en producción es arriesgado. Además, los previews de Vercel (`*.vercel.app`) no comparten sitio con el API y no sirven para probar el multijugador (ADR-0010).

## Opciones consideradas

1. **Staging desde `main` y producción desde una rama `production` (elegida).**
   - A favor: todo merge se prueba en un entorno real antes de salir; la promoción es un *fast-forward* explícito.
   - En contra: cambia la rama de producción de Vercel y suma un paso para publicar.
2. **Producción desde `main` y staging desde una rama `staging`.**
   - A favor: Vercel no cambia.
   - En contra: staging queda como una rama secundaria que se desincroniza, y los merges a `main` salen a producción sin pasar por staging.
3. **Solo producción, con entornos de PR de Railway.**
   - A favor: es más barato.
   - En contra: no hay un staging estable con dominio propio, así que las cookies y el OAuth no se pueden probar.

## Decisión

**Railway**: un proyecto con dos entornos, `staging` y `production`, cada uno con su propio Postgres y su servicio `server`.

| | staging | production |
|---|---|---|
| Rama | `main` (deploy automático) | `production` |
| API | `api.staging.memo-clash.eyasser-batas.dev` | `api.memo-clash.eyasser-batas.dev` |
| Web (Vercel) | `staging.memo-clash.eyasser-batas.dev`, asignado a `main` | `memo-clash.eyasser-batas.dev` |

- **Promoción a producción por commit explícito:** el workflow manual `promote.yml` (`workflow_dispatch`) recibe un `sha` y, antes de publicar, verifica que:
  1. el commit está en `main`;
  2. su CI pasó;
  3. staging está corriendo **ese mismo** commit y responde sano en `/health`.

  Si todo se cumple, empuja ese `sha` a `production` (*fast-forward*). Nunca hay commits directos en `production`, y no se usa `git push origin main:production`, porque `main` puede haber avanzado después de probar staging.
- **Cambios incompatibles del protocolo en dos releases** (ADR-0014): primero se promueve un servidor que acepta N y N-1; cuando está sano en producción, se promueve la web con N. En releases sin cambio incompatible, el orden entre Vercel y Railway no importa.
- **Verificación antes de promover:** una partida completa entre dos navegadores limpios (sin sesión previa) en staging.
- **Cookies:** cada par web/API comparte el dominio registrable `eyasser-batas.dev`, así que la cookie sigue siendo *same-site* en ambos entornos (ADR-0010).
- **Vercel:**
  - La *Production Branch* pasa de `main` a `production` (*Project Settings → Environments → Production → Branch Tracking*).
  - `staging.memo-clash.eyasser-batas.dev` se asigna a la rama `main` como dominio de Preview.
  - Los previews de PR siguen funcionando, pero solo para el modo solitario.
  - **Este cambio altera el comportamiento actual (hoy `main` es producción) y requiere la aprobación del usuario.**
- **Configuración como código:** en `.railway/railway.ts` (Infrastructure as Code de Railway), un solo archivo para el proyecto, que usa `ctx.environment` para variar rama, dominios y variables por entorno.
  - Su documentación muestra fuente `github(repo, { branch, rootDirectory })`, `healthcheck: "/health"`, `domains`, `env` con referencias a la base de datos (`db.env.DATABASE_URL`) y `preserve()` para secretos gestionados fuera del archivo.
  - Se aplica con `railway config apply`, después de previsualizar el plan.
  - **No se usa `railway.json`:** Config as Code está obsoleto, los servicios nuevos ya no pueden adoptarlo y deja de funcionar el 2027-01-01.
  - *Watch paths* del servidor: `apps/server/**`, `packages/game/**`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.tool-versions`, `.dockerignore` y `.railway/**`. Son todos los archivos que cambian el build de la imagen.
  - **A confirmar en la referencia de IaC:** cómo se declaran la ruta del Dockerfile (`apps/server/Dockerfile`), el comando *pre-deploy* de migraciones y los *watch paths*. Si alguno no existe en el DSL, se configura en el dashboard y se documenta aquí.
- **Variables por entorno:** `DATABASE_URL` (referencia al Postgres del entorno), `BETTER_AUTH_SECRET` (distinto en cada entorno, con `preserve()`), `BETTER_AUTH_URL`, `WEB_ORIGIN`, y más adelante `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`, `RESEND_API_KEY` y `EMAIL_FROM`.
- **Autenticación aislada por entorno**, para que staging nunca mande a producción:
  - `BETTER_AUTH_URL` y los orígenes de confianza (`WEB_ORIGIN`) propios de cada entorno.
  - URIs de redirección de Google registradas por entorno (`https://api.staging.memo-clash…/api/auth/callback/google` y la de producción).
  - La URL base de los enlaces mágicos sale de `WEB_ORIGIN` del entorno.
  - Desarrollo local por `http://localhost`: la cookie de sesión sin `Secure` solo cuando `NODE_ENV=development`.
- **Acceso a staging para quien prueba:** la *Deployment Protection* de Vercel puede pedir iniciar sesión en Vercel en los deploys que no son de producción. Para staging se desactiva la protección del dominio `staging.memo-clash…`, o se configura una excepción para ese dominio. **A confirmar** qué permite el plan de Vercel del usuario (las excepciones por dominio pueden requerir un plan de pago).
- **"Wait for CI"** activado en ambos entornos (ADR-0015). Respaldos solo en producción (ADR-0017).

### Pasos manuales del usuario

1. Instalar o autorizar la app de GitHub de Railway en `yasskate/memory_game` y aceptar los permisos actualizados que requiere "Wait for CI".
2. En el proveedor DNS de `eyasser-batas.dev`, crear los CNAME de `memo-clash`, `staging.memo-clash`, `api.memo-clash` y `api.staging.memo-clash`, con los valores que muestren Vercel y Railway al agregar cada dominio.
3. En Vercel: cambiar la *Production Branch* a `production`, agregar `staging.memo-clash.eyasser-batas.dev` asignado a `main` y definir `VITE_API_URL` para Production y para la rama `main`.
4. Aprobar la protección de rama en `main` y en `production` (la aplica el asistente con `gh api`).
5. Más adelante (fase de cuentas): las credenciales de Google OAuth y Resend, que se crean en las consolas de cada proveedor.

### Lo que el asistente puede hacer con aprobación

- Con Railway CLI/MCP: crear el proyecto, los entornos `staging` y `production`, los Postgres, los servicios, las variables y los dominios personalizados; escribir y aplicar `.railway/railway.ts`; consultar logs y deploys.
- Con `gh`: crear la rama `production`, el workflow `promote.yml` y las reglas de protección de rama.

## Consecuencias

- Positivas: migraciones, auth y partidas se prueban en un entorno idéntico antes de producción; la promoción es explícita y reversible.
- Negativas: hay dos bases de datos y dos servicios (más costo en Railway); publicar requiere un paso extra; cambia la rama de producción de Vercel.
- Pendiente: crear la rama `production` desde el `main` actual antes de cambiar Vercel, para que producción no quede sin deploy.
