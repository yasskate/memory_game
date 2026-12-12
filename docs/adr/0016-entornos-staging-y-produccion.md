# ADR-0016: Entornos: staging y producción

- Estado: Aceptado. **La instrucción de configurar el límite de gasto de 10 USD (pasos manuales) fue reemplazada por ADR-0020** (2026-12-12): solo alerta en 8 USD.
- Fecha: 2026-12-08
- Revisado: 2026-12-08 (revisión externa, hallazgos R28, R29); 2026-12-10 (releases por tag, acceso a staging, modo Serverless y protecciones)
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
| Rama | `main` (deploy automático en cada merge) | `production`, movida solo por el workflow de releases |
| API | `api.staging.memo-clash.eyasser-batas.dev` | `api.memo-clash.eyasser-batas.dev` |
| Web (Vercel) | `staging.memo-clash.eyasser-batas.dev`, asignado a `main` | `memo-clash.eyasser-batas.dev` |

- **Publicación a producción por tag de release:**
  - `main` despliega a staging en cada merge. Producción se publica creando un tag con versión semántica (`vMAYOR.MENOR.PARCHE`, por ejemplo `v1.2.0`).
  - Vercel y Railway despliegan desde ramas, no desde tags. Por eso el workflow `release.yml` se dispara con cada tag `v*` y:
    1. verifica que el commit del tag está en `main`, que su CI pasó y que staging corre ese mismo commit sano en `/health`;
    2. mueve la rama `production` a ese commit (*fast-forward*), y Vercel y Railway despliegan producción desde ahí;
    3. crea un **GitHub Release** con notas generadas a partir de los PRs.
  - Si una verificación falla, no se publica nada y el workflow explica por qué.
  - **Volver atrás**: el mismo workflow, ejecutado a mano (`workflow_dispatch`) con un tag anterior, regresa `production` a esa versión. Es la única excepción al *fast-forward*.
  - La rama `production` es un mecanismo interno: nadie la mueve a mano.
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
- **Acceso a staging para quien prueba:** Vercel activa por defecto *Vercel Authentication* en los proyectos nuevos, lo que obliga a iniciar sesión en Vercel para ver los previews. En el plan Hobby no hay excepciones por dominio, así que **se desactiva *Vercel Authentication* en este proyecto**. Todos los previews y staging quedan públicos. Es aceptable: el código ya es público, el proyecto no es comercial y staging usa su propia base con datos de prueba.
- **Modo Serverless en el servidor de staging**, para no gastar créditos cuando nadie lo usa. Railway duerme el servicio tras unos 10 minutos sin tráfico de salida y lo despierta con la siguiente petición (la primera tarda unos segundos más). Para que pueda dormir:
  - la instancia solo envía su latido a Postgres mientras tiene partidas activas (ADR-0011);
  - el pool de Postgres cierra las conexiones inactivas.

  **A confirmar al crear staging:** la documentación de Railway advierte que la red privada no funciona con este modo. Si se confirma, el servidor de staging queda siempre encendido. El Postgres de staging y todo producción quedan siempre encendidos.
- **Protecciones** (además de `main`, ADR-0015):
  - **Rama `production`:** nadie puede hacer push directo, ni el administrador; solo el workflow de releases puede moverla (excepción de la regla para GitHub Actions).
  - **Tags `v*`:** solo el administrador puede crearlos, para que nadie más pueda disparar un despliegue a producción.
- **"Wait for CI"** activado en ambos entornos (ADR-0015). Respaldos propios a Cloudflare R2, solo en producción (ADR-0017).

### Pasos manuales del usuario

1. Instalar o autorizar la app de GitHub de Railway en `yasskate/memory_game` y aceptar los permisos actualizados que requiere "Wait for CI".
2. En el DNS de `eyasser-batas.dev`, que administra **Vercel** (sus nameservers son `ns1/ns2.vercel-dns.com`): los subdominios de Vercel se crean solos al agregarlos al proyecto, y los de Railway se agregan como CNAME en *Vercel → Domains → eyasser-batas.dev → DNS Records*. En total son los CNAME de `memo-clash`, `staging.memo-clash`, `api.memo-clash` y `api.staging.memo-clash`, con los valores que muestren Vercel y Railway al agregar cada dominio.
3. En Vercel:
   - cambiar la *Production Branch* a `production`, después de que exista esa rama;
   - agregar `staging.memo-clash.eyasser-batas.dev` asignado a `main`;
   - desactivar *Vercel Authentication* en *Settings → Deployment Protection*;
   - definir `VITE_API_URL` para Production y para la rama `main`.
4. Aprobar las reglas de protección de `main`, `production` y los tags `v*` (las aplica el asistente con `gh api`).
5. Crear una cuenta de Cloudflare R2 (nivel gratuito), un *bucket* para los respaldos y sus credenciales de acceso (ADR-0017).
6. Crear una cuenta de Healthchecks.io (nivel gratuito) con dos avisos, limpieza diaria y respaldo semanal, y configurar en Railway la alerta de 8 USD y el límite de 10 USD (ADR-0018).
7. Más adelante (fase de cuentas): las credenciales de Google OAuth y Resend, que se crean en las consolas de cada proveedor.

### Lo que el asistente puede hacer con aprobación

- Con Railway CLI/MCP: crear el proyecto, los entornos `staging` y `production`, los Postgres, los servicios, las variables y los dominios personalizados; escribir y aplicar `.railway/railway.ts`; consultar logs y deploys.
- Con `gh`: crear la rama `production`, el workflow `release.yml` y las reglas de protección de ramas y tags.

## Consecuencias

- Positivas: migraciones, auth y partidas se prueban en un entorno idéntico antes de producción; cada publicación es una versión con nombre y notas, y volver atrás es ejecutar el workflow con un tag anterior.
- Negativas: hay dos bases de datos y dos servicios (más costo en Railway); publicar requiere un paso extra; cambia la rama de producción de Vercel.
- Pendiente: crear la rama `production` desde el `main` actual antes de cambiar Vercel, para que producción no quede sin deploy.
