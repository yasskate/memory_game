# Plan de implementación: fase 3b

- Estado: aprobado (2026-12-11). Ajustes de la ronda 1 del orquestador y decisiones del usuario incorporados; el límite de gasto se resolvió en ADR-0020.
- Autor: Codex `gpt-6.1-terra` (planificador). Revisión: sesión orquestadora.
- **La sección "Ajustes de la ronda 1 de revisión", al final, prevalece sobre el resto del plan.**

**Alcance:** infraestructura, publicación y operación del servidor base. La fase 3b no implementa identidad ni partidas multijugador. La arquitectura sitúa la limpieza, los respaldos y el ensayo de recuperación en fase 8; este plan los adelanta porque son requisitos explícitos del encargo.

Base revisada: `main` local en `3ccf7c01ebbdc4ded81a505a81ac5e0fd07a0131`. Antes de ejecutar el plan, el orquestador debe actualizar y comprobar `origin/main`.

## Decisiones y bloqueos que condicionan el plan

1. **El commit de staging debe poder demostrarse.** El `/health` actual comprueba Postgres, pero no devuelve el SHA. Además, los *watch paths* pueden omitir el deploy de un commit que solo cambie documentación. El release debe fallar si no puede verificar el SHA exacto; para publicar ese commit se hará un redeploy explícito de staging y se comprobarán también la web y la API.
2. **La restauración tiene un hueco por resolver antes de admitir datos personales.** El ADR-0017 exige reaplicar los borrados posteriores al respaldo. Un `deletion_log` contenido únicamente en ese respaldo no puede conocer borrados posteriores. Hay que diseñar y probar una copia independiente y durable de esos eventos antes de habilitar el borrado de cuentas; no afirmar que el ensayo inicial resuelve ese caso. Si la solución cambia una decisión normativa, requiere un ADR nuevo.
3. **La partida completa exigida por ADR-0016 aún no existe.** En 3b se valida la infraestructura y el juego solitario. Antes de la primera publicación del multijugador, una partida completa entre dos navegadores limpios en staging es obligatoria; no se sustituye por `/health`.
4. **El workflow de release necesita identidad propia.** Un push con `GITHUB_TOKEN` no dispara el workflow CI de `push`. Se propone una GitHub App dedicada, con permisos mínimos y bypass únicamente para `production`; hay que probar que el push active CI, Railway y Vercel, y que «Wait for CI» no quede bloqueado. [Documentación de GitHub](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow).
5. **Serverless es condicional.** Se prueba solo en el servidor de staging con Postgres por red privada. Si no funciona o no despierta correctamente, staging queda siempre encendido, como indica ADR-0016.

## Contratos compartidos

| Elemento | Staging | Producción |
|---|---|---|
| Railway | Proyecto `memo-clash`, entorno `staging` | Mismo proyecto, entorno `production` |
| Rama | `main` | `production`, movida exclusivamente por release |
| Servicios | `postgres`, `server`, `cleanup` | `postgres`, `server`, `cleanup`, `backup` |
| Región | US East, Virginia, para servidor y Postgres | Igual |
| Web | `https://staging.memo-clash.eyasser-batas.dev` | `https://memo-clash.eyasser-batas.dev` |
| API | `https://api.staging.memo-clash.eyasser-batas.dev` | `https://api.memo-clash.eyasser-batas.dev` |
| `DATABASE_URL` | Referencia privada al Postgres de staging | Referencia privada al Postgres de producción; nunca cruzar entornos |
| `PORT`, `HOST`, `LOG_LEVEL` | `PORT` de Railway; `HOST=0.0.0.0`; `LOG_LEVEL=info` | Igual |
| `BETTER_AUTH_URL`, `WEB_ORIGIN` | URL de API y origen web de staging | URL de API y origen web de producción |
| `BETTER_AUTH_SECRET` | Secreto propio, preservado fuera de Git | Otro secreto, preservado fuera de Git |
| `VITE_API_URL` | URL de API de staging, asignada en Vercel a `main` | URL de API de producción, en Production |
| `HEALTHCHECK_URL` | URL privada del aviso diario de `cleanup` | URLs privadas distintas para `cleanup` y `backup` |
| Variables de R2 | Ninguna | Solo en `backup`: endpoint, bucket, access key y secret key |
| Limpieza | `node dist/cleanup.js`, `0 9 * * *` UTC | Igual |
| Respaldo | No hay | `backup`, semanal a las 09:00 UTC; día por decidir; cuatro copias |
| CI | Workflow `CI`: `changes`, `verify`, `server-integration`, `docker` | Mismo workflow en push a `production` |
| Release | `.github/workflows/release.yml`; tag `vX.Y.Z` | Promoción y rollback desde el mismo workflow |

`BETTER_AUTH_*` y `WEB_ORIGIN` quedan preparados para las fases posteriores; el servidor actual solo consume su configuración existente. Google OAuth, Resend, cookies y revocación de sesiones pertenecen a fases posteriores. Los previews de PR son públicos y solo sirven para modo solitario.

## Cortes de código: un PR por corte

Cada PR apunta a un diff de **hasta unas 800 líneas**. Si una estimación se supera, se divide manteniendo un resultado verificable. Todos parten de `main`, pasan `pnpm verify` desde la raíz y los checks aplicables de CI. Los cambios de cuentas y plataformas de la sección siguiente no forman parte de estos PR.

### PR 1 — Identidad del despliegue y comprobación de salud

- **Objetivo:** que el release pueda comprobar el SHA completo que ejecuta la API de staging junto con el estado de Postgres. Definir un campo público de versión en `/health` o un endpoint equivalente; la identidad debe venir del despliegue real y no permitir un valor vacío en Railway.
- **Archivos:** `apps/server/src/app.ts`, configuración y tests del servidor; Dockerfile o configuración de build solo si hace falta transportar el SHA; documentación del contrato.
- **Pruebas, TDD:** tests de respuesta sana, fallo de Postgres y SHA ausente o inválido; integración con Postgres y prueba de la imagen final. Verificar que el SHA mostrado coincide con el deployment de Railway.
- **Dependencias:** ninguna. Puede desarrollarse en paralelo con PR 2 y PR 3.
- **Riesgo:** un SHA inyectado en runtime que no corresponda a la imagen daría una falsa seguridad. Verificar la procedencia del valor en un deploy real y fallar cerrado.

### PR 2 — Infraestructura declarativa y alineación de Postgres

- **Objetivo:** declarar `.railway/railway.ts` para ambos entornos: fuente GitHub desde la raíz del monorepo, servicios, referencias privadas, dominios, región, `server`, `cleanup`, *healthcheck*, migración pre-deploy y rutas vigiladas. Preparar `backup` para el PR 4.
- **Archivos:** `.railway/railway.ts`, dependencias y configuración mínima del SDK si las exige; `docker-compose.yml`, `.github/workflows/ci.yml` si la versión mayor asignada por Railway difiere de 17; documentación operativa.
- **Validación:** revisar la [referencia IaC de Railway](https://docs.railway.com/infrastructure-as-code/reference): ya documenta `build.dockerfilePath`, `build.watchPatterns` y `preDeploy`. Confirmar la clave de cron para servicios y la versión instalada del SDK con tipos y `railway config plan` en cada entorno. No copiar claves de `railway.json`: pertenece a Config as Code obsoleto.
- **Pruebas:** validación de tipos y plan sin aplicar; build Docker desde la raíz; CI con migración desde `main`, `/health` y los tres puntos de entrada. Comprobar cambios relevantes y no relevantes de los *watch paths*. Confirmar la versión real con `SHOW server_version` y alinear **ambas** imágenes Postgres de CI y Compose.
- **Dependencias:** la alineación final requiere crear o inspeccionar primero el Postgres real. Puede prepararse en paralelo con PR 1 y PR 3.
- **Riesgos:** crear recursos duplicados al aplicar IaC, root directory incorrecto o configuración omitida. Inspeccionar el plan para ambos entornos; si el DSL no admite una propiedad, configurarla en dashboard y documentar valor, ubicación y responsable, sin inventar una clave.

### PR 3 — Publicación y rollback

- **Objetivo:** implementar `.github/workflows/release.yml` y helpers pequeños y comprobables.
- **Archivos:** workflow, scripts y sus tests, documentación del proceso.
- **Reglas de publicación:**
  1. Aceptar únicamente `vX.Y.Z` sin sufijos; resolver el tag a commit y verificar que pertenece a `main`.
  2. Comprobar CI exitosa del commit exacto en `main`, SHA exacto de la API y de la web desplegados en staging, y `/health` sano. Fallar cerrado ante información ausente, despliegue anterior o error de API.
  3. Verificar que `production` es ancestro del commit; moverla con la GitHub App mediante actualización condicionada al SHA anterior, para evitar carreras. Crear el GitHub Release con notas generadas.
  4. Serializar publicaciones y rollback. En `workflow_dispatch`, aceptar exclusivamente un tag anterior existente; ejecutar la lógica confiable desde `main`, validar el destino y hacer la actualización excepcional hacia atrás con comparación del SHA anterior. Explicar que migraciones aditivas **no** se revierten automáticamente.
  5. Distinguir el fallo antes de mover la rama del fallo posterior, por ejemplo al crear el GitHub Release: informar del estado real y permitir recuperar el paso sin repetir una promoción insegura.
- **Pruebas, TDD:** tags inválidos, commit fuera de `main`, CI fallida o pendiente, SHA distinto, health fallido, no fast-forward, carrera, concurrencia, rollback inválido y fallo tras mover rama. En un repositorio o ramas de prueba, ensayar el evento real de App → CI → Railway/Vercel antes de proteger producción.
- **Dependencias:** PR 1 para la comprobación exacta; puede desarrollarse en paralelo con PR 2. La activación requiere la GitHub App y las protecciones aprobadas.
- **Riesgos:** `Wait for CI` considera suites, y el release mismo puede afectar su espera. No darlo por resuelto mediante mocks: comprobar el ciclo real, sin desactivar la protección.

### PR 4 — Respaldos y restauración

- **Objetivo:** servicio cron de producción con `pg_dump` comprimido, subida a R2, retención de cuatro copias y aviso de éxito. Mantener `cleanup` con su imagen actual; el backup puede tener Dockerfile propio con cliente Postgres compatible con la versión real.
- **Archivos:** por ejemplo `apps/backup/` con Dockerfile, script y tests; `.railway/railway.ts`; runbook de recuperación y cambios necesarios en CI.
- **Pruebas, TDD:** fallo de dump, subida o listado; no borrar copias anteriores si no se confirmó la nueva; selección de las cuatro copias del prefijo correcto; reintentos y ejecuciones repetidas; ping solo después de éxito completo y sin secretos en logs. Integración con Postgres efímero y almacenamiento S3 compatible; restaurar el dump y verificar esquema y datos de prueba. Construir y ejecutar la imagen en CI.
- **Dependencias:** Postgres real y su versión; PR 2 para conectar el servicio. Puede prepararse en paralelo con PR 3.
- **Riesgos:** credenciales, eliminación excesiva y dump irrestaurable. Usar credenciales limitadas al bucket y prefijo; no apuntar nunca la restauración de ensayo a producción. El runbook debe incluir cancelación de partidas `playing`, conservación de sesiones de invitado, RPO de 7 días y objetivo de RTO de 4 horas. El problema independiente de `deletion_log` queda registrado como bloqueo previo a datos personales.

### PR 5 — Manual operativo y validación de extremo a extremo

- **Objetivo:** consolidar configuración real, pasos manuales, publicación, rollback, recuperación y evidencias; corregir solo lo necesario que revelen los ensayos.
- **Archivos:** documentación de operaciones y, si hace falta, pequeños ajustes de configuración o tests. Las decisiones arquitectónicas nuevas van en un ADR nuevo; no se reescriben decisiones aceptadas.
- **Pruebas:** ejecutar el runbook con un respaldo real en una base de staging desechable; medir tiempo; probar alertas y releases controlados. Ejecutar `pnpm verify` y CI.
- **Dependencias:** PR 1–4 y operaciones iniciales.
- **Riesgo:** documentación que describa una configuración no aplicada. Registrar nombres y valores no secretos contrastados con cada plataforma.

## Operaciones ordenadas — no son PRs

**Regla de autorización:** cada acción del orquestador sobre cuentas de Railway o GitHub requiere confirmación previa del usuario, incluidas consultas y aplicación de cambios. El usuario realiza directamente las acciones de su columna.

| Orden | Responsable | Operación |
|---|---|---|
| 1 | Usuario | Autorizar la app de GitHub de Railway para el repo y los permisos de «Wait for CI». Crear cuentas y bucket de R2, dos avisos de Healthchecks.io y facilitar secretos mediante los mecanismos de cada plataforma, sin enviarlos al repo. Aprobar el diseño de GitHub App para releases. |
| 2 | Orquestador, con aprobación | Inspeccionar estado real de GitHub/Railway. Crear el proyecto y entornos, Postgres separados en Virginia y verificar su versión mayor. No exponer Postgres públicamente. |
| 3 | Equipo, por PR | Preparar PR 1–4 según sus dependencias; alinear Postgres en PR 2. Revisar y fusionar cada PR con sus checks. |
| 4 | Orquestador, con aprobación | Crear `production` desde el `main` confirmado **antes** de cambiar Vercel. Crear o instalar la GitHub App de release y configurar sus secretos con permisos mínimos. |
| 5 | Orquestador, con aprobación | Revisar `railway config plan` por entorno; aplicar `railway config apply` solo tras aprobar el plan. Configurar en dashboard los ajustes no soportados por el DSL, incluidos cron o «Wait for CI» si corresponde. Verificar migraciones y `/health`. |
| 6 | Usuario | En Vercel `yb-memory-game`, agregar el dominio de producción; cambiar Production Branch a `production`; asignar el dominio de staging a `main`; desactivar Vercel Authentication y definir `VITE_API_URL` por entorno. Verificar Root Directory `apps/web` y acceso a archivos fuera de él. |
| 7 | Usuario y orquestador, con aprobación para Railway | Registrar dominios de API en Railway; el usuario agrega en DNS de Vercel los CNAME exactamente como los entregue Railway. Confirmar los registros web que Vercel cree o solicite y esperar certificados HTTPS. |
| 8 | Usuario | Alerta de gasto de **8 USD**, sin límite duro (ADR-0020; ya configurada); conectar los avisos de Healthchecks.io al correo. Configurar los secretos de R2 y URLs de aviso en los servicios correspondientes. |
| 9 | Orquestador, con aprobación | Probar staging, modo Serverless y cron; verificar backup real y restauración aislada. Si Serverless no funciona con la red privada, dejarlo apagado. Finalizar PR 5. |
| 10 | Usuario aprueba; orquestador aplica con aprobación | Aplicar reglas: `main` exige `verify`, `server-integration`, `docker`, PR sin revisión obligatoria y bypass de admin; `production` solo permite la App de release; `v*` solo admin. Probar permisos efectivos, incluidos push directo rechazado y rollback autorizado. |
| 11 | Usuario y orquestador, con aprobación | Usuario crea un tag de release autorizado. Observar promoción, CI y despliegues; verificar producción. Ensayar rollback a un tag anterior en condiciones controladas y volver a promover mediante el procedimiento aprobado. |

Los servicios cron ejecutan el comando de inicio y deben terminar; Railway usa UTC y puede retrasar algunos minutos la ejecución. [Documentación de cron](https://docs.railway.com/cron-jobs).

## Verificación manual de aceptación

| Qué comprobar | Cómo | Resultado esperado |
|---|---|---|
| Aislamiento y región | Inspeccionar servicios, región y referencias de variables en Railway | Dos Postgres distintos en Virginia; cada servicio apunta solo a su entorno. |
| DNS y TLS | Abrir las cuatro URLs HTTPS y comprobar certificados | Web y API de cada entorno responden con certificado válido. |
| Web | Abrir ambas webs y un preview de PR en navegador limpio | Juego solitario funcional; staging y previews accesibles sin login de Vercel. |
| Migración | Revisar deploy y tabla de migraciones; provocar fallo en un entorno desechable | Pre-deploy aplica migraciones; un fallo impide activar la nueva versión. |
| Salud y versión | Consultar `/health` y comparar SHA con el tag y el deployment | `200`, Postgres accesible y SHA exacto; con base inaccesible falla. |
| Filtros y CI | PR solo de docs y PR con cambio relevante; revisar cuatro jobs | Jobs terminan; pasos pesados se omiten solo donde corresponde. Un fallo de detección falla cerrado. |
| Deploy desde ramas | Fusionar cambio controlado en `main`; después promover | Staging sigue `main`; producción solo cambia tras release. «Wait for CI» espera y luego despliega. |
| Serverless | Dejar staging inactivo, observar suspensión y solicitar `/health` | Si se activa: duerme y despierta con acceso privado a Postgres. Si falla: desactivado y documentado. |
| Limpieza | Ejecutar cron fuera de horario y revisar registros y aviso | Proceso termina, cierra conexiones y el aviso diario recibe éxito. |
| Backup | Ejecutar cron de producción; inspeccionar R2 y Healthchecks | Dump nuevo válido, como máximo cuatro del prefijo, aviso semanal recibido; no hay backup de staging. |
| Restauración | Restaurar un backup real en base desechable de staging; comprobar datos y medir | Restauración usable dentro del objetivo de 4 h; nunca se sobrescribe producción. El caso de borrados posteriores queda bloqueado hasta contar con su registro independiente. |
| Alertas | Enviar prueba de Healthchecks y revisar ajustes de gasto | Correo recibido; alerta de 8 USD visible y sin límite duro (ADR-0020). |
| Protecciones | Intentar pushes y creación de tag con identidades autorizadas y no autorizadas | Reglas efectivas; App puede promover y hacer rollback, usuarios no autorizados no. |
| Release y rollback | Tag válido y luego `workflow_dispatch` con tag anterior en ensayo controlado | Promoción solo con validaciones completas; rollback mueve al commit elegido; CI y ambos proveedores despliegan. |
| Fallos de release | Ensayar SHA distinto, CI fallida y health fallido | Ninguno mueve `production` ni crea un release antes de validar. |

## Definición de terminado

- PR 1–5 fusionados, `pnpm verify` y CI en verde; versión mayor de Postgres alineada entre Railway, Compose y CI.
- Ambos entornos, dominios, certificados, variables aisladas, migraciones, cron, monitoreo y límites de gasto verificados.
- Backup real en R2 y restauración aislada ensayada; procedimiento y limitación de borrados posteriores documentados.
- Protecciones efectivas y flujo real de publicación y rollback comprobados, incluido «Wait for CI».
- Infraestructura de 3b operativa; **la publicación del multijugador** permanece condicionada a las fases funcionales, a la prueba de partida completa de ADR-0016 y a resolver la recuperación de borrados antes de admitir datos personales.

## Preguntas y supuestos antes de empezar

1. **GitHub App:** ¿el usuario puede crear e instalar una App dedicada para el repo y conservar su clave como secreto? Confirmar que la regla de `production` permite exactamente esa identidad y el rollback, sin conceder bypass general al administrador.
2. **Día del respaldo:** se propone domingo a las 09:00 UTC; confirmar día y margen de alerta de Healthchecks.io. Coincide con la limpieza diaria, como establece ADR-0017.
3. **Ensayo de recuperación:** autorizar una base desechable separada en staging y definir cómo evitar que el ensayo afecte al servicio de pruebas.
4. **Registro independiente de borrados:** decidir diseño y fase de entrega antes de habilitar cuentas o borrado; requiere solución durable fuera de la base restaurada y prueba de reaplicación.
5. **Primer release:** elegir versión inicial y confirmar si existe un tag anterior apropiado para ensayar rollback. No crear tags de prueba `v*` en producción sin aprobación.
6. **Capacidades reales de plataforma:** comprobar disponibilidad del límite de gasto, restricciones de rulesets, claves de IaC, Serverless con red privada y atribución de SHA de Vercel/Railway. Si alguna capacidad no permite cumplir un ADR, detener esa parte y proponer un ADR sustituto; no relajar silenciosamente la regla.
## Ajustes de la ronda 1 de revisión (prevalecen)

1. **Respaldos fuera de la fase 3b.** La arquitectura los ubica en la fase 8, y hasta la fase 4 no hay datos de jugadores que respaldar. El **PR 4 (respaldos y restauración) pasa a la fase 8**, junto con el ensayo de restauración y las cuentas de R2. En 3b sí entra el cron de **limpieza** (`cleanup`), que ya existe en la imagen y se configura en `.railway/railway.ts`.
2. **El hueco de `deletion_log` en una restauración es real**, pero no aplica todavía: aún no hay borrado de cuentas. Queda como requisito de la fase 8: los borrados también se registran fuera de la base (por ejemplo, en R2) para poder reaplicarlos tras restaurar. Ese cambio irá en un ADR nuevo que complemente ADR-0017. No bloquea la 3b.
3. **Identidad del workflow de releases: llave de despliegue, no GitHub App.**
   - Que un push con `GITHUB_TOKEN` no dispare otros workflows **no afecta**: `production` siempre avanza a un commit que ya pasó la CI en `main`, y los *check suites* son por commit, no por rama. "Wait for CI" de Railway ve esos checks completos.
   - Vercel y Railway reciben el evento de push por sus propias apps de GitHub, sin importar quién empujó.
   - Para mover `production` con la regla de protección, basta una **llave de despliegue (deploy key) con escritura**, guardada como secreto del repo y como única excepción (*bypass*) de la regla de `production`. Es más simple que una GitHub App.
   - **A confirmar al configurar:** que las reglas del repo permiten llaves de despliegue como excepción. Si no, se evalúa la GitHub App.
4. **Versión desplegada, sin redeploys forzados.**
   - **Servidor:** `/health` devuelve `version` con el SHA de `RAILWAY_GIT_COMMIT_SHA`, la variable que Railway inyecta en despliegues desde GitHub. En los entornos de Railway, si falta, el servidor no arranca; en local vale `"dev"`.
   - **Web:** el build de Vercel escribe `version.json` con `VERCEL_GIT_COMMIT_SHA`.
   - **Comprobación del release:** como las rutas vigiladas hacen que staging no redespliegue con commits que solo tocan documentación, el release **no exige el SHA idéntico**. Exige que el commit desplegado en staging tenga **el mismo contenido** en las rutas del servidor que el commit del tag (`git diff --quiet <desplegado> <tag> -- <rutas vigiladas>`), y lo mismo con las rutas de la web.
5. **Cortes resultantes de la 3b:**
   - **PR 1, versión desplegada:** `/health` con `version` y `version.json` en la web, con sus tests.
   - **PR 2, infraestructura declarativa:** `.railway/railway.ts` con `server` y `cleanup` en ambos entornos, y la versión de Postgres alineada en compose y CI. Va después de crear el Postgres real (operación 2).
   - **PR 3, releases y rollback:** `release.yml` con la comprobación del ajuste 4, la llave de despliegue, la serialización y el rollback.
   - **PR 4, manual de operaciones:** era el PR 5; consolida la configuración real y los pasos manuales.
6. **Operaciones:**
   - Se quitan de la 3b las cuentas de R2 y el aviso de respaldo de Healthchecks.io (pasan a la fase 8). Healthchecks.io se usa solo para la limpieza diaria.
   - La alerta de gasto se configura al crear el proyecto (operación 2), no al final. Desde ADR-0020 es solo una alerta de 8 USD, sin límite duro.
7. **Primer release:** `v0.1.0`. El ensayo de rollback se hace después, con `v0.1.1` y volviendo a `v0.1.0`, sin tags de prueba.
8. **Partida completa entre dos navegadores:** confirmado que no aplica en la 3b. Es requisito antes de publicar el multijugador (fase 5).

## Decisiones del usuario y hechos de la operación 2 (2026-12-11)

- **Confirmados:** respaldos en la fase 8 (ajuste 1), llave de despliegue para los releases (ajuste 3), primer release `v0.1.0` (ajuste 7), commits y PRs en inglés.
- **Operación 2 hecha:** proyecto `memo-clash` en Railway, con los entornos `production` y `staging` (staging duplicado de producción, así que comparten el servicio `Postgres` pero cada uno tiene su volumen). Ambos Postgres están en US East (`us-east4-eqdc4a`). Railway asignó por defecto la región `sfo`, y el volumen se migró con un parche de configuración.
- **Postgres 18** (`ghcr.io/railwayapp-templates/postgres-ssl:18`). El PR 2 sube compose y CI de 17 a 18; con las imágenes `postgres:18`, el volumen de compose se monta en `/var/lib/postgresql`.
9. **Límite de gasto, resuelto en ADR-0020 (2026-12-12): solo alerta en 8 USD, sin límite duro, ya configurada.** Contexto original: en Railway, la alerta y el límite son **por workspace**, y el workspace también contiene "Huitzillin Server". Un límite duro de 10 USD podría detener también Huitzillin. Las opciones evaluadas fueron: alerta de 8 USD con límite de 20 USD, solo la alerta, o el límite de 10 USD de ADR-0018 aceptando ese riesgo (contexto histórico; la decisión está en ADR-0020).
