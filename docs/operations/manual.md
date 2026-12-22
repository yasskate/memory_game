# Manual operativo de Memo Clash

Guía por tareas para operar los entornos, publicar versiones y recuperarse de fallos (fase 3b). Solo registra hechos contrastados con GitHub, Railway y Vercel, o con el código del repo. Lo que no se pudo comprobar está marcado **a verificar**. Nunca se escriben secretos: solo el nombre de la variable y dónde se define.

Decisiones de fondo: ADR-0016 (entornos y releases), ADR-0017 (retención y respaldos), ADR-0018 (validación, logs, monitoreo), ADR-0019 (sesiones) y ADR-0020 (alerta de gasto).

## 1. Mapa de entornos

| Entorno | Web | API | Rama de git | Entorno de Railway |
|---|---|---|---|---|
| Producción | `memo-clash.eyasser-batas.dev` | `api.memo-clash.eyasser-batas.dev` | `production` | `production` |
| Staging | `staging.memo-clash.eyasser-batas.dev` | `api.staging.memo-clash.eyasser-batas.dev` | `main` | `staging` |

Las demás ramas generan previews de Vercel (solo modo solitario; no comparten sitio con el API).

### Vercel

- Proyecto `yb-memory-game`, *Root Directory* `apps/web`.
- *Production Branch* = `production` (`link.productionBranch`). Se cambia en *Settings → Environments → Production → Branch Tracking*, no en *Settings → Git*.
- *Vercel Authentication* desactivada (`ssoProtection` es `null`), para que staging y los previews sean públicos (ADR-0016).
- `memo-clash.eyasser-batas.dev` es el dominio de producción y `staging.memo-clash...` está asignado a la rama `main` (`gitBranch`) como dominio de Preview.
- Verificado por API (2026-12): los tres puntos anteriores. Para comprobarlos, solo lectura:

  ```bash
  vercel api /v9/projects/yb-memory-game --scope yasser-batas-projects          # link.productionBranch, ssoProtection
  vercel api /v9/projects/yb-memory-game/domains --scope yasser-batas-projects  # dominios y gitBranch
  ```
- La web publica `version.json` con `VERCEL_GIT_COMMIT_SHA`.

### Railway

- Proyecto `memo-clash`, con los entornos `production` y `staging`.
- Servicios:
  - `server` (verificado en Railway con `get-service-config`): Dockerfile `apps/server/Dockerfile`, pre-deploy `node dist/migrate.js`, healthcheck `/health`. El `server` de staging **duerme cuando está inactivo** (`sleepApplication`); la primera petición tras dormir tarda más. Producción siempre encendido.
  - `cleanup`: cron `0 9 * * *` (UTC), ejecuta `node dist/cleanup.js` y termina. Railway puede retrasar unos minutos la ejecución.
    - Cada ejecución vence retos, cancela partidas huérfanas, **borra invitados inactivos** (sin actividad en 184 días más un periodo de renovación de sesión, es decir 185 días, ADR-0017; la actividad es `user.last_active_at`, no las sesiones ni las partidas, que se borran antes), purga sesiones y verificaciones vencidas, y borra partidas `expired`/`cancelled` de más de 5 días. Los invitados se borran por lotes de 100 (hasta 50 lotes por ejecución), cada uno en su transacción, con el orden de bloqueos documentado en `apps/server/src/cleanup/deleteGuest.ts`; revalida la inactividad bajo bloqueo, anonimiza sus asientos versus y no inventa resultados.
    - `user.last_active_at` lo actualizan la creación del invitado, la renovación de sesión, el cambio de apodo, el cierre de sesión y **toda escritura de partida** (crear, unirse, iniciar, terminar) mediante `touchUserActivity` (`apps/server/src/auth/activity.ts`), que además toma primero el bloqueo de la fila `user`. Una escritura nueva que represente actividad del usuario debe llamarlo en su transacción.
    - Si algún invitado falla, la ejecución termina con código 1 y **no** avisa a Healthchecks.io; el invitado se reintenta al día siguiente. Los logs solo llevan conteos (`deletedGuests`, `skippedGuests`, `failedGuests`) y errores saneados, nunca ids ni apodos.
    - Los sockets de las sesiones revocadas los cierra la revalidación del servidor cada 10 minutos (fase 5, PR 6b; ADR-0019), como una ausencia normal: el retraso aceptado es de hasta 10 minutos, y mientras tanto toda escritura de ese invitado en la base se rechaza.
  - `Postgres`: imagen `postgres-ssl:18`, región `us-east4-eqdc4a` (Virginia). Cada entorno tiene el suyo, con su volumen. Sin acceso público.
- Verificado en Railway: en staging `sleepApplication` es `true`; los watch patterns, el pre-deploy `node dist/migrate.js`, el healthcheck `/health` y la región `us-east4-eqdc4a` coinciden con `railway.ts`. Producción: `server` y `cleanup` desplegaron `fcdc71d` y las migraciones se aplicaron. La programación del cron de `cleanup` sale de `railway.ts` (no se leyó aparte en la plataforma).
- La fuente (rama, watch paths, "Wait for CI") está en `.railway/railway.ts`.
- `GET /health` devuelve `version` con el SHA desplegado (de `RAILWAY_GIT_COMMIT_SHA`).

### DNS

- La zona `eyasser-batas.dev` vive en **Vercel DNS** (nameservers `ns1.vercel-dns.com` y `ns2.vercel-dns.com`).
- Los subdominios del API son CNAME hacia Railway, cada uno con un TXT `_railway-verify.<host>`. Los valores exactos los muestra Railway (`railway domain status <dominio>`).
- Los subdominios web son CNAME hacia el destino Vercel del proyecto.

### Agregar un dominio web asociado a una rama

El dashboard no permite asignar un dominio a una rama, así que se hace con la API de Vercel:

```bash
vercel api /v10/projects/yb-memory-game/domains -X POST \
  -f name=<dominio> -f gitBranch=<rama> --scope yasser-batas-projects
```

- Falla con `400` si la rama es la *Production Branch* (`production`): el dominio de producción se agrega sin `gitBranch`.
- El registro DNS requerido sale de:

  ```bash
  vercel api /v6/domains/<dominio>/config -q projectIdOrName=yb-memory-game --scope yasser-batas-projects
  ```

  y se crea con la CLI (verificado: así se crearon los CNAME y TXT de `api.staging.memo-clash`, `api.memo-clash`, `memo-clash` y `staging.memo-clash`, comprobados con `dig @ns1.vercel-dns.com`):

  ```bash
  vercel dns add eyasser-batas.dev <nombre> CNAME <valor> --scope yasser-batas-projects
  vercel dns add eyasser-batas.dev <nombre> TXT <valor> --scope yasser-batas-projects
  vercel dns ls eyasser-batas.dev --scope yasser-batas-projects   # listar registros
  vercel dns rm <rec_id> --scope yasser-batas-projects            # borrar uno
  ```

  Mantén `--scope yasser-batas-projects` en todos los comandos `vercel api`.
- Este comando cambia Vercel: ejecútalo solo con aprobación del propietario.

### Gotcha: caché del resolvedor local

El resolvedor DNS de tu máquina puede servir respuestas viejas (por ejemplo, un dominio recién creado que "no existe"). Comprueba contra un servidor autoritativo o público:

```bash
dig @ns1.vercel-dns.com staging.memo-clash.eyasser-batas.dev
dig @1.1.1.1 api.memo-clash.eyasser-batas.dev
```

## 2. Secretos y variables

Ningún valor secreto vive en el repo. `.railway/railway.ts` los declara con `preserve()`: conserva lo que haya en Railway y no crea nada.

| Nombre | Dónde se define | Estado |
|---|---|---|
| `BETTER_AUTH_SECRET` | Dashboard de Railway, servicio `server`, **un valor aleatorio distinto por entorno** | **Pendiente.** Obligatorio desde el PR 2 de la fase 4: el servidor no arranca sin él (falla cerrado). Crearlo en ambos entornos antes de fusionar ese PR. La migración corre en pre-deploy, así que puede quedar aplicada aunque el despliegue falle por falta del secreto |
| `HEALTHCHECK_URL` | Dashboard de Railway, servicio `cleanup`, solo en producción | Definida en `cleanup` de producción. Staging tiene su propio chequeo en Healthchecks.io o ninguno; **nunca la misma URL**, para que un fallo de staging no apague ni aparente la salud de producción |
| `CLIENT_IP_HEADER` | Dashboard de Railway, servicio `server`, por entorno | **Pendiente. Bloqueo de activación** del multijugador (ver "Activación por entorno"). `x-real-ip` o sin definir; declarada con `preserve()` en `railway.ts`. Ver "Cuotas y IP del cliente" |
| `VERSUS_ENABLED` | `.railway/railway.ts`, servicio `server`, por entorno | Declarada `'true'` en **staging** y `'false'` en producción (fase 5, PR 11); nada cambia en Railway hasta que el propietario apruebe el `railway config plan`. Solo el valor exacto `true` abre los retos 1 contra 1; cualquier otro valor o su ausencia los deja cerrados. Ver "Interruptor del multijugador" |
| `PRODUCTION_DEPLOY_KEY` | Secreto del GitHub Environment `production-release` | Configurado |

Las demás variables (`DATABASE_URL`, `BETTER_AUTH_URL`, `WEB_ORIGIN`, `HOST`, `LOG_LEVEL`) las declara `railway.ts`. `VITE_API_URL` la define el propietario en Vercel, por entorno; en producción tiene efecto con el siguiente release (producción sigue en v0.1.0): hasta entonces la web de producción es solo solitario.

### Cuotas y IP del cliente

Las cuotas viven en Postgres (tabla `rate_limit_windows`, ventanas fijas con upsert atómico; una sola réplica por entorno, pero segura entre dos procesos durante el solape de un deploy). `cleanup` borra las ventanas vencidas. Hoy solo `POST /api/guests` aplica un límite: **20 por hora por IP**; responde `429 { error: 'rate-limited', limit, retryAfterSeconds }` con `Retry-After`. Una petición que solo reutiliza una sesión existente devuelve su cupo. La base guarda un hash con clave (HMAC con `BETTER_AUTH_SECRET`) de la IP, nunca la IP; los logs solo llevan conteos agregados por minuto (`rate-limit.rejected`).

**Decisión sobre la IP.** Railway documenta `X-Real-IP` como la IP remota del cliente (Networking > Specs & Limits). `X-Forwarded-For` no está documentado como saneado, así que nunca se lee, y `trustProxy` de Fastify queda apagado. Sin configuración el servidor usa la dirección del socket, que siempre es segura pero en Railway es el proxy: todos los clientes compartirían un solo cupo de 20 por hora. Por eso `CLIENT_IP_HEADER=x-real-ip` se activa por entorno solo después de verificar, en staging, que el borde sobrescribe un `X-Real-IP` enviado por el cliente (ni lo deja pasar ni lo quita):

La comprobación son **dos pruebas, en staging, con el interruptor cerrado y la variable ya desplegada**, y las dos deben pasar. Ninguna sola distingue "el borde sobrescribe la cabecera" de "el borde la quita" (en ese caso todas las peticiones caen en la dirección compartida del proxy):

1. **Prueba de suplantación (desde la máquina A).** Enviar 20 creaciones de invitado sin cookies, cambiando el valor de `X-Real-IP` en cada una: `curl -s -X POST https://api.staging.memo-clash.eyasser-batas.dev/api/guests -H 'Origin: https://staging.memo-clash.eyasser-batas.dev' -H 'X-Protocol-Version: 1' -H 'Content-Type: application/json' -H 'X-Real-IP: 203.0.113.<n>' -d '{"nickname":"prueba<n>"}'`. La 21.ª debe responder `429`. Si no llega el `429`, el borde deja pasar la cabecera del cliente (se puede suplantar el límite): dejar la variable sin definir y detenerse.
2. **Prueba de cliente distinto (justo después, con A todavía limitada).** Desde otra IP pública (otra red, por ejemplo el hotspot de un teléfono) enviar **una** creación de invitado. Debe responder `201`. Si responde `429`, el borde quita la cabecera y todos caen en la dirección del proxy compartido: dejar la variable sin definir y detenerse.
3. Un valor ausente o que no sea una IP válida cae a la dirección del socket.

Esto consume el cupo por hora de staging de esas IPs (por eso se espera a que pase la hora antes de repetirlo) y **no se ejecuta contra producción**: producción se verifica solo con la autorización del propietario, con el mismo procedimiento, cuando le toque abrirse.

**Bloqueo de activación:** mientras `CLIENT_IP_HEADER` no esté verificada con **las dos pruebas** y definida, todos los clientes comparten un único cupo de 20 invitados por hora. No se debe abrir el multijugador (`VERSUS_ENABLED`) en un entorno hasta que `CLIENT_IP_HEADER` esté verificada y definida en ese mismo entorno. La verificación se hace **con el interruptor cerrado**: `POST /api/guests` no depende de él (ver "Activación por entorno"). `cleanup` conserva cada ventana 1 hora después de su fin, para que la diferencia entre el reloj de la app y el de la base no borre una ventana viva. Un cupo solo se consume al intentar crear un invitado de verdad: reutilizar una sesión no lo toca, y se cuenta dentro de la misma transacción que crea al invitado: si esta falla (nick tomado, error), el cupo se revierte con ella. El servidor no debe ser alcanzable por una vía que no pase por el borde de Railway (red privada de otros servicios) mientras la variable esté activa.

### Interruptor del multijugador

`VERSUS_ENABLED` (servicio `server`) decide si existen las rutas de retos: `POST /api/matches`, `GET /api/matches/:code`, `POST /api/matches/:code/cancel` y `POST /api/matches/:code/release`. Cerrado (el valor por defecto) responden el `404 { error: 'not-found' }` genérico, igual que una ruta inexistente; Socket.IO rechaza todo handshake con el error tipado `unavailable` (fase 5, PR 5). `GET /api/features` responde `{ versus: boolean }` sin sesión y con `Cache-Control: no-store`: la web lo consulta para activar o no la tarjeta «Reto 1 contra 1»; el solitario nunca depende de esa respuesta. Un cambio de valor requiere un reinicio del servicio (se lee al arrancar).

Cuotas de los retos, en Postgres y serializadas por identidad (el bloqueo de la fila `user` que toma `touchUserActivity`): 3 retos abiertos, 1 partida activa o reserva de asiento, 10 retos creados por hora por identidad (`429 rate-limited`, `create-challenge`) y 30 consultas o entradas por minuto por IP (`room-join`). Los retos vencen a las 24 horas, al leerlos o al intentar entrar, sin esperar al `cleanup`. Abrir el interruptor en un entorno exige antes verificar `CLIENT_IP_HEADER` (sección anterior), porque el límite por IP depende de ella.

### Activación por entorno (fase 5, PR 11)

El multijugador se abre entorno por entorno, siempre en este orden; nada de esto se hace desde un PR. `POST /api/guests` no está detrás del interruptor, así que la verificación de la IP se hace **antes** de abrirlo:

1. **Definir la IP del cliente, con el interruptor aún cerrado.** El propietario define `CLIENT_IP_HEADER=x-real-ip` en el servicio `server` del entorno (dashboard de Railway; `railway.ts` la declara con `preserve()`, un `apply` no la toca) y el servicio se despliega o reinicia.
2. **Probar la cabecera** con las dos pruebas de "Cuotas y IP del cliente" (suplantación y cliente distinto): el borde debe sobrescribir un `X-Real-IP` enviado por el cliente. **Si falla, se quita la variable y se detiene todo**: no se abre el interruptor (el cupo de invitados sería compartido).
3. **Plan y apply.** Solo entonces `railway config plan --environment staging --out <archivo>` (sección 7): debe mostrar `VERSUS_ENABLED` de `false` a `true` en `server` y nada más (`railway.ts` ya lo declara para staging). El propietario aprueba ese plan exacto y se ejecuta `railway config apply --environment staging --plan <archivo> --yes`. Nunca sin esa aprobación.
4. **Comprobar** con `curl -s -H 'X-Protocol-Version: 1' https://api.staging.memo-clash.eyasser-batas.dev/api/features` que responde `{"versus":true}` (`/api/features` exige la cabecera `X-Protocol-Version`, igual a `PROTOCOL_VERSION` de `packages/game/src/protocol.ts`, hoy `1`; sin ella responde `426`) y que la web muestra «Reto 1 contra 1» activo; después, la tabla "Verificación manual en staging" del plan de la fase 5 (partida entre dos navegadores limpios, despliegue durante una partida, WebSocket a través del proxy de Railway).

Producción sigue **el mismo orden** más adelante, solo con la autorización explícita del propietario y después de completar la tabla en staging: pasos 1 y 2 en producción, y luego un release (`railway.ts` pasa `VERSUS_ENABLED` a `"true"` para producción, se publica por la sección 4) cuyo plan aprueba el propietario antes del apply.

**Retroceso completo.** (a) Apagado inmediato: poner `VERSUS_ENABLED=false` en la variable del dashboard del entorno, desplegar o reiniciar el servicio y verificar con `curl -s -H 'X-Protocol-Version: 1' https://api.staging.memo-clash.eyasser-batas.dev/api/features` en staging (o `https://api.memo-clash.eyasser-batas.dev/api/features` en producción; la cabecera es `PROTOCOL_VERSION`, hoy `1`) que responde `{"versus":false}` (rutas `404` y sockets `unavailable`; no se toca ningún dato). **El despliegue o reinicio necesario cancela las partidas en curso con `server-update`** (se avisa a los dos jugadores, regla 29); las salas en espera sobreviven (se entregan al proceso nuevo), aunque nadie podrá entrar mientras esté cerrado. (b) Después, un PR que ponga la declaración de `railway.ts` en `"false"` y un plan aprobado por el propietario: sin esto, la declaración sigue en `true` y un `apply` posterior reabriría el multijugador. Para volver a un release anterior, la sección 5.

### Operación del multijugador (fase 5)

- **Cuotas y límites** (todos en Postgres salvo los de conexión): 20 invitados por hora por IP, 10 retos por hora por identidad, 3 retos abiertos y 1 partida activa o reserva por identidad, 30 entradas por minuto por IP, 10 volteos por segundo y 5 solicitudes de revancha por minuto por conexión. Un rechazo responde el error tipado con el límite que aplicó.
- **Logs.** Solo ids de partida, de conexión y de jugador; nunca códigos de reto, URLs completas, cookies, tokens ni correos (ADR-0018). Los rechazos por límite se agregan por minuto (`rate-limit.rejected`). Eventos útiles: `match.started`, `match.finished` (con el tipo de resultado), `match.forfeit` (con la causa: `disconnect`, `leave` o `inactivity`), `match.cancelled` (con el motivo: `both-absent`, `server-update`, `owner-lost`, `persistence-failure` o `creator-cancelled`; solo `matchId`), `match.persistence-failed` (alerta: el resultado no se pudo guardar y la partida se cancela), `shutdown.bound-exhausted` (el cierre agotó su límite de 10 s), `room-notifier.connection-lost`, `lease.renewal-failed`.
- **Staging duerme** (ADR-0016): el latido, el barrido de dueños muertos y la revalidación de sesiones corren solo mientras el proceso tiene sockets, salas o partidas; un proceso ocioso no consulta la base. Al arrancar hace un único barrido. Los jugadores que vuelven tras una caída despiertan el proceso y el siguiente minuto barre.
- **Despliegues.** Un deploy envía `SIGTERM` al proceso viejo: deja de admitir, **cancela solo sus partidas en curso** (`server-update`, se avisa a los dos jugadores) y entrega las salas en espera (que **no** se pierden, regla 29); el nuevo toma las concesiones. Si un proceso muere sin avisar, sus partidas en curso pasan a ser elegibles para `owner-lost` a los 2 minutos sin latido; las cancela el barrido de otra instancia en su siguiente minuto activo (solo corre mientras ese proceso tiene sockets, salas o partidas), una vez al arrancar, o en el momento en que un jugador de esa partida vuelve a entrar; la limpieza diaria es el respaldo. Hasta entonces el jugador que vuelve espera con `moved` (hasta 3 minutos).
- **Rollback.** Volver a un release anterior (sección 5) cancela las partidas en curso igual que un deploy y deja las salas en espera. Las migraciones de la fase 5 son aditivas (`0002` a `0005`), así que un release anterior sigue funcionando con la base nueva.

### Sockets y propiedad de salas (fase 5, PR 5)

Socket.IO comparte el servidor HTTP del API (mismo dominio, WebSocket con polling de respaldo, sin Redis ni afinidad de sesión; una sola réplica). El handshake exige, en este orden: interruptor abierto (`unavailable`), `Origin` igual a `WEB_ORIGIN` (`forbidden-origin`), `protocolVersion` (`version-unsupported` con `client: old | new`, ADR-0014), catálogo `cardFaceIds` válido (`invalid-request`) y la cookie de sesión de Better Auth con la misma revalidación que HTTP (`unauthorized`; si la comprobación falla por la base, el error no lleva `data` y el cliente reintenta). Los mensajes de más de 16 KB cierran la conexión. Los logs usan solo un id de conexión aleatorio, `matchId` y el asiento: nunca cookies, códigos ni URLs. En Railway hay que comprobar en staging (interruptor abierto solo en una prueba controlada) que el proxy mantiene la conexión.

Una sala en espera la sirve un solo proceso a la vez (fase 5, PR 5b). El dueño es `matches.owner_instance` mientras `lease_expires_at` esté en el futuro (concesión de 60 s, `ROOM_LEASE_MS`, ADR-0021). `room:join` la adquiere o renueva bajo el bloqueo de la fila de la partida; otro proceso solo puede tomarla cuando venció o fue liberada, y mientras tanto responde `moved` con `retryAfterSeconds` al `room:join`, sin sentar a nadie; el cliente espera y vuelve a preguntar por una conexión nueva hasta 90 s. La concesión solo se toma si la admisión tuvo éxito. Cada 20 s (`INSTANCE_HEARTBEAT_MS`) el proceso renueva las concesiones de sus salas y su `server_instances.heartbeat_at`; si una concesión ya no es suya (otro proceso la tomó), cierra el transporte de esos sockets (no `disconnect(true)`, que el cliente no reintenta) para que se reconecten solos al dueño. Además, cada proceso deja de emitir para una sala 10 s antes del vencimiento que calculó él mismo, por si estuvo detenido. Si la partida pasó a un estado terminal (cancelada, vencida), el latido publica ese estado a los ocupantes en lugar de expulsarlos. Una sala que se queda sin ocupantes devuelve la concesión al instante. Toda publicación de estado (`room:state`, `state_version`) se condiciona al dueño en la misma sentencia SQL, así que un proceso que perdió la concesión no publica nada, aunque su memoria lo crea dueño. `claimStart` exige la concesión viva del proceso que lo pide y la limpia al pasar a `playing` (`owner_instance` queda como dueño de la partida); dos procesos nunca inician la misma partida (`twoInstancesCannotStartSameMatch`).

`SIGTERM` (en `index.ts`, antes de cerrar el servidor): el proceso deja de admitir `room:join`, devuelve todas sus concesiones y cierra los sockets de sus salas en espera; los clientes se reconectan a la instancia nueva, que toma las salas. Durante la superposición de un deploy, un invitado que llega a la instancia nueva mientras la vieja aún sirve la sala recibe `moved` y reintenta hasta que la vieja la libera. Si un proceso muere sin liberar, la sala queda sin servir hasta que vence la concesión (60 s como máximo).

Las cancelaciones y liberaciones por HTTP las atiende cualquier proceso: tras el commit lo avisan por Postgres `LISTEN/NOTIFY` (canal `room_changed`, payload `instanceId:matchId`, nunca un código), y el dueño revalida a sus ocupantes desde la base y publica. Se eligió `LISTEN/NOTIFY` sobre sondear la base porque ya existe, llega en milisegundos y no añade infraestructura; cada proceso mantiene una conexión del pool para escuchar y la recupera con esperas crecientes (1 s a 30 s) si se pierde. Si una notificación se pierde, el latido de 20 s revalida cada sala contra la base. Con el interruptor cerrado no se registra ni se escucha nada. Las versiones de `room:state` salen de `matches.state_version`, que crece en la base con cada estado publicado, así que una sala reconstruida en otro proceso nunca envía una versión menor.

### La partida en curso (fase 5, PR 6a)

La partida empieza sola cuando **los dos asientos tienen una conexión viva en el proceso dueño** (estar sentado no basta) y los catálogos de los dos clientes comparten caras para la dificultad (si no, la vista lleva `startBlockedReason: 'catalog-insufficient'`). `claimStart` es la única puerta: pasa a `playing`, fija `owner_instance` y guarda el apodo de cada jugador; el mazo y el primer turno se sortean en memoria justo antes. El estado de la partida vive en memoria del proceso dueño (ADR-0011); toda orden, temporizador y presencia pasa por la cola de la sala. Los fallos se tapan a los 900 ms aunque la partida esté en pausa. Si falta un jugador, la partida se pausa (`card:flip` responde `paused`) y corre la gracia de 60 s del que lleva más tiempo ausente; si al vencer siguen ausentes los dos, se cancela sin resultado (`both-absent`); si no, pierde el ausente (`disconnect`). Una reconexión que llega a la cola antes del vencimiento gana. `room:leave` en partida es abandono inmediato (`leave`). Si el jugador en turno no voltea en 2 minutos hay aviso (`deadlines.inactivityWarningAt`) y a los 3 pierde (`inactivity`); la cuenta se congela mientras la partida está en pausa. La duración (`duration_ms`) cuenta desde el primer volteo válido sin las pausas. El resultado se guarda (idempotente, `where status = 'playing'`) **antes** de publicar el estado final y `match:finished`; con tres intentos fallidos (esperas de 1 s y 3 s) la partida se cancela con `persistence-failure`, se registra el incidente y la cancelación se reintenta hasta que la base responda. **Ciclo de vida de la instancia (fase 5, PR 6b).** El latido (cada 20 s) mantiene viva la fila de `server_instances` mientras el proceso tenga salas o partidas en curso; un proceso ocioso no escribe, para que staging pueda dormir (ADR-0016). Una vez al arrancar, en cada minuto en que el proceso tiene sockets, salas o partidas, y cuando un jugador de la partida vuelve a entrar, cada instancia cancela con `owner-lost` las partidas en curso cuyo dueño lleva más de 2 minutos sin latido (una sola sentencia que vuelve a comprobar `status = 'playing'`, así que dos instancias a la vez la cancelan una sola vez); la limpieza diaria (ADR-0017) hace lo mismo como respaldo. En `SIGTERM` el proceso deja de admitir, cancela solo sus partidas en curso con `server-update` (regla 29: publica el estado cancelado antes de cerrar los sockets, para que los jugadores vean "cancelada por actualización"), devuelve las concesiones de las salas en espera y cierra los transportes. Cada 10 minutos revalida las sesiones de sus sockets: los de una sesión revocada o vencida (cierre de sesión, invitado borrado) pierden la conexión como una ausencia normal (pausa y gracia) y al reconectar el handshake responde `unauthorized`.

### La revancha (fase 5, PR 7)

Al terminar una partida (resultado ya guardado y anunciado) cualquiera de los dos jugadores, con ambos conectados, puede pedir la revancha con `rematch:request`. La oferta lleva un `offerId` y vence a los 30 s (`REMATCH_OFFER_TTL_MS`); la ve el otro jugador en `RoomView.rematch` y en el aviso `rematch:offered`. El otro la acepta o rechaza con `rematch:respond`; quien ofreció no puede responder su propia oferta (`invalid`), un `offerId` viejo da `stale-offer`, y si ambos la piden a la vez (solicitudes cruzadas) se acepta sola. Que alguien salga (`room:leave`) o pierda la conexión cancela la oferta. Aceptar crea **una sola** sucesora (`matches.rematch_of` único, bajo el bloqueo de la partida anterior): misma dificultad, los mismos dos jugadores en los mismos asientos ya reservados, dueña este proceso con su concesión; un aceptar repetido devuelve la misma partida. Antes de crearla se comprueba la cuota de una partida activa o reserva para **las dos** identidades (`quota-exceeded` si alguna la tiene), en el orden de bloqueos de siempre (usuarios por id, instancia, partida). Ambos reciben `rematch:started` y el estado con la sucesora; la web la sigue sola, y la partida empieza como cualquiera (los dos conectados, `claimStart`, mazo y turno nuevos). La sucesora es **exclusiva** de esos dos jugadores: nadie más se sienta en ella aunque quede un asiento libre (`full`), y si uno la libera (`room:leave` del segundo asiento o `POST /release`) o el creador la cancela, se cancela entera (`creator-cancelled`) en lugar de abrir el asiento. Mientras espera cuenta como partida activa de **las dos** identidades en todas las cuotas (crear retos, entrar a otro reto, otra revancha). La creación comprueba, dentro de su transacción y justo antes de insertar, que los dos sigan conectados y que la oferta siga viva; una oferta pasada de los 30 s no se puede aceptar aunque su temporizador no haya corrido todavía (se marca vencida). Quien vuelve a la partida terminada por otro proceso ve la revancha aceptada con el código de la sucesora (se lee de `rematch_of`). Salir de la sucesora en espera (cualquiera de los dos asientos) la cancela; la creación se vuelve a comprobar como último paso antes de confirmar. Una partida terminada que el proceso ya no conserva (otro proceso, o pasada la retención) muestra `rematch.state = 'unavailable'`; la retención espera a que termine una oferta abierta. La web ofrece "Pedir la revancha otra vez" tras una oferta vencida, rechazada o cancelada. Los terceros y los comandos que nombran la partida anterior reciben `stale-match`. El límite es de 5 solicitudes por minuto por conexión.

### Rotar la llave de despliegue

Regla: el repo debe tener **exactamente una** deploy key con escritura (`gh repo deploy-key list`). El bypass `DeployKey` del ruleset no está atado a una llave (`actor_id` nulo): cualquier deploy key con escritura salta la regla de `production`. Por eso rotarla no requiere cambiar el ruleset, y una llave vieja con escritura debe borrarse.

La llave pública está registrada como *deploy key* "release workflow: production branch", con escritura, y es el único bypass de la regla de `production`.

1. Genera el par en un directorio temporal:

   ```bash
   d=$(mktemp -d) && ssh-keygen -t ed25519 -N "" -C "release workflow: production branch" -f "$d/key"
   ```

2. Registra la pública con escritura, con un título distinto del actual mientras conviven:

   ```bash
   gh repo deploy-key add "$d/key.pub" --repo yasskate/memory_game --title "release workflow: production branch (new)" --allow-write
   ```

3. Guarda la privada como secreto del Environment:

   ```bash
   gh secret set PRODUCTION_DEPLOY_KEY --env production-release --repo yasskate/memory_game < "$d/key"
   ```

4. Borra la llave vieja (no hay que tocar el ruleset): `gh repo deploy-key list` y luego `gh repo deploy-key delete <id>`.
5. Borra los archivos locales: `rm -rf "$d"`.
6. Comprueba con un release o rollback real que el workflow sigue pudiendo empujar (o espera al siguiente).

Estos pasos cambian GitHub: requieren aprobación del propietario.

## 3. Protecciones de GitHub (rulesets)

Estado aplicado, leído con `gh api` (repo `yasskate/memory_game`):

| Ruleset | Rama o tag | Reglas | Bypass |
|---|---|---|---|
| `main: PR + green CI` | `refs/heads/main` | `deletion`, `non_fast_forward`, `pull_request` (0 aprobaciones), `required_status_checks`: `verify`, `server-integration`, `docker` (GitHub Actions) | Rol de administrador del repo |
| `production: release deploy key only` | `refs/heads/production` | `update`, `deletion`, `non_fast_forward` | Solo la deploy key |
| `v* tags: admin-only creation` | `refs/tags/v*` | `creation` | Rol de administrador |
| `v* tags: immutable` | `refs/tags/v*` | `update`, `deletion`, `non_fast_forward` | Ninguno |

Consecuencia: nadie, ni el administrador, mueve `production` a mano; los tags `v*` solo los crea un administrador y nunca se modifican ni se borran.

Verificación de solo lectura:

```bash
gh api repos/yasskate/memory_game/rulesets --jq '.[]|[.id,.name,.enforcement]|@tsv'
gh api repos/yasskate/memory_game/rules/branches/production
gh api repos/yasskate/memory_game/rulesets/<id> --jq .current_user_can_bypass
```

`current_user_can_bypass` devuelve `always` si tu identidad puede saltarse el ruleset y `never` si no (por ejemplo, para tu usuario en `production`).

## 4. Publicar una versión

Precondiciones:

- La CI de `main` está en verde para el commit que vas a publicar (`verify`, `server-integration`, `docker`).
- Staging sirve contenido equivalente a ese commit. Staging despliega en los push a `main` que tocan las rutas vigiladas (`WATCH_PATHS` de `.railway/railway.ts`), y "Wait for CI" de Railway espera a que pasen los checks. Un commit solo de documentación no redespliega staging, y no hace falta.
- El commit **ya contiene `release.yml`**: en un push de tag, GitHub ejecuta el YAML del commit etiquetado.

Comandos (tags anotados, versión semver estricta `vX.Y.Z`):

```bash
git fetch origin
git tag -a vX.Y.Z <sha> -m "Release vX.Y.Z"
git push origin vX.Y.Z
```

Debes ser administrador del repo (regla de creación de tags).

Qué comprueba el workflow (`.github/workflows/release.yml`, lógica en `scripts/release/`, siempre ejecutada desde `main`), en este orden y sin mover nada hasta el final:

1. el tag tiene el formato `vX.Y.Z` y resuelve al commit empujado;
2. ese commit está en `main`;
3. la CI de ese commit pasó los tres checks requeridos;
4. calcula el movimiento de `production` (fast-forward en promoción);
5. staging sirve contenido equivalente: compara el SHA de `/health` y de `version.json` de staging con el tag, solo en las rutas del servidor y de la web (no exige SHA idéntico);
6. mueve `production` con la deploy key (`--force-with-lease` sobre el SHA comprobado);
7. recomprueba el tag remoto y crea el GitHub Release con notas generadas.

Cómo leer el resultado: abre la ejecución en *Actions → Release* y el **Summary** del job. Éxito: `production moved (...) from <sha> to <sha>`, o `did not move production: it was already at <sha>` si ya estaba ahí. Si falla, ver la sección 6.

Después, verifica producción:

- `https://api.memo-clash.eyasser-batas.dev/health` responde sano (200, Postgres accesible).
- El SHA desplegado (`version` de `/health`) tiene el mismo contenido que el tag en las rutas vigiladas del servidor: `git diff --stat <desplegado> <tag> -- <rutas del servidor>; echo "exit=$?"` (las mismas rutas de la sección 6). Salida vacía y `exit=0` significan contenido igual; cualquier salida de archivos o un `exit` distinto de 0 significa que no se puede dar por equivalente (un error de git también cuenta como fallo). Producción usa los mismos watch paths que staging: si la promoción solo cambia archivos fuera de ellos, Railway conserva el deployment anterior y `version` no será el SHA del tag; es normal.
- Solo si el tag cambió rutas vigiladas se espera un deployment nuevo y `version` igual al SHA exacto del tag.
- Web: compara `https://memo-clash.eyasser-batas.dev/version.json` con el tag de la misma forma, sobre las rutas de la web. Vercel construye cada push, así que normalmente coincide con el SHA del tag.

## 5. Rollback

Desde una versión anterior, ejecuta el workflow a mano desde `main`:

```bash
gh workflow run release.yml --ref main -f tag=vX.Y.Z
```

(o *Actions → Release → Run workflow*, rama `main`). Con otra rama el job se omite. El rollback valida el tag, que esté en `main` y que su CI esté en verde; mueve `production` a ese commit y **no crea Release**.

- Las migraciones son aditivas (ADR-0006) y **no se revierten**: el servidor antiguo debe tolerar el esquema actual. El Summary lo recuerda.
- La cola usa `concurrency.queue: max`: ninguna ejecución se cancela. Aun así, tras encolar un rollback revisa la lista de Actions (`gh run list --workflow release.yml`) para confirmar que se ejecutó.
- Tras el rollback, verifica los deploys de Railway y Vercel y el `version` de `/health` de producción.

## 6. Recuperación de releases fallidos

Si el job falla, el Summary (función `summarize` de `scripts/release/lib.mjs`) dice en qué estado quedó `production`:

| Mensaje del Summary | Significado | Qué hacer |
|---|---|---|
| `Failed BEFORE moving production` | Falló una validación; no se tocó nada | Corrige la causa que muestra el paso fallido y vuelve a ejecutar |
| `production IS at <sha>` (*moved*) | La rama ya está en el destino, pero falló un paso posterior | No repitas la promoción: vuelve a ejecutar el workflow; el movimiento es un no-op y solo termina el Release |
| `production was NOT moved` (*unchanged*) | El push no ocurrió | Es seguro volver a ejecutar |
| `production is at an unexpected SHA` (*unexpected*) | Alguien movió la rama | Inspecciónala en GitHub antes de reintentar |
| `production state is UNKNOWN` | No se pudo leer el remoto | Revisa la rama en GitHub antes de reintentar |
| `GitHub Release: UNKNOWN` | La respuesta pudo perderse después de que GitHub creara el Release | Revisa *Releases*; si existe, vuelve a ejecutar (se omite la creación) |

Casos concretos:

- Si `production` ya está en el tag pero falta el Release y staging ya no coincide, el job **falla cerrado**. No crees el Release a mano: espera a que staging sirva contenido equivalente (que despierte o se redespliegue) y vuelve a ejecutar.
- **Staging ya se adelantó al tag** (`production` está en el tag, falta el Release, y `main` avanzó con cambios relevantes): esperar o redesplegar no lo arregla. No rebobines staging. Camino recomendado: cuando la CI de `main` esté en verde y staging despliegue ese HEAD, crea un nuevo tag de parche (`vX.Y.Z+1`) sobre el HEAD actual de `main`. Ese tag promueve hacia adelante y crea su propio Release. El Release del tag viejo no se crea nunca: déjalo anotado en las notas del Release nuevo (editándolas con `gh release edit`).
  Para comparar lo desplegado en staging con el tag:

  ```bash
  curl -s https://api.staging.memo-clash.eyasser-batas.dev/health     # "version" del servidor
  curl -s https://staging.memo-clash.eyasser-batas.dev/version.json    # SHA de la web
  git diff --stat <sha-desplegado> <tag> -- apps/server packages/game apps/web/package.json package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json .tool-versions .dockerignore .railway   # servidor
  git diff --stat <sha-desplegado> <tag> -- apps/web packages/game package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json .tool-versions                                          # web
  ```

  Cómo leerlo: salida vacía y `exit=0` (añade `; echo "exit=$?"` a cada comando) en cada lista de rutas significan contenido equivalente; cualquier archivo listado o un `exit` distinto de 0 es una diferencia o un error y cuenta como fallo. Son las rutas de `.railway/railway.ts` y `scripts/release/lib.mjs`.
- Un rollback fallido que quedó *moved* no crea Release: confirma que la rama llegó al destino y revisa los deploys.

## 7. Railway

Todo cambio de infraestructura pasa por `.railway/railway.ts` (necesita Railway CLI 5.42.1 o posterior y el proyecto enlazado; `pnpm install` en la raíz):

```bash
railway config plan --environment staging --out <archivo>
# El propietario revisa y aprueba ese plan exacto. Postgres y su volumen no deben aparecer con cambios.
railway config apply --environment staging --plan <archivo> --yes
```

Repite para `production`. Reglas:

- Nunca apliques sin la aprobación explícita del propietario del plan exacto, y nunca desde CI.
- No uses `--confirm-destructive` de forma rutinaria; un plan que borra algo se detiene y se consulta.
- Lo no declarable se hace en el dashboard: dominios personalizados del servicio `server` (*Service → Settings → Networking*; luego `railway config plan --environment <entorno>` para detectar deriva), `BETTER_AUTH_SECRET` y `HEALTHCHECK_URL`.

**Deriva:** `railway config plan --environment <entorno>` compara `railway.ts` con la plataforma; si muestra cambios, hay deriva (alguien cambió algo en el dashboard o el archivo está atrasado). Para inspeccionar el estado importado sin escribir nada, usa `railway config pull --json --environment <entorno>` (solo lectura, verificado con `--help`). **No** uses `railway config pull` sin `--json`: escribe archivos y puede sobrescribir `.railway/railway.ts` (hace falta `--force` si ya existe, pero no lo uses). Evita también `--include-variables`, que inserta valores de variables en el archivo.

Operación diaria (solo lectura salvo `redeploy`):

```bash
railway logs --service server --environment production        # logs del servicio
railway redeploy --service server --environment staging       # redespliega el último deployment (cambia el servicio: pedir aprobación)
railway domain status api.memo-clash.eyasser-batas.dev --service server --environment production
curl -s https://api.memo-clash.eyasser-batas.dev/health        # status, Postgres y "version" (SHA desplegado)
curl -s https://memo-clash.eyasser-batas.dev/version.json      # SHA de la web
```

`railway logs` transmite en vivo por defecto; con `--lines` o `--since` trae historial. No pegues en tickets ni chats logs con URLs, correos, cookies, tokens o códigos de invitación (ADR-0018; el servidor ya los omite).

Staging duerme cuando no hay tráfico: si `/health` tarda, vuelve a pedirlo antes de concluir que falló.

## 8. Monitoreo y gasto

- **Healthchecks.io** avisa si `cleanup` deja de correr (aviso diario, ADR-0018): `HEALTHCHECK_URL` está definida en `cleanup` de producción. Staging usa su propio chequeo o ninguno, nunca la misma URL.
- **Gasto:** alerta por correo de **8 USD** al mes en el workspace de Railway, **sin límite duro** (ADR-0020). El workspace se comparte con otro proyecto, así que la alerta cubre ambos y nada se apaga solo. Para revisar el consumo: `railway usage` y `railway usage limit`. Si llega la alerta, el propietario decide qué apagar.
- **Respaldos:** diferidos a la fase 8 (ADR-0017). Hasta entonces la base de producción no tiene respaldo propio y el plan Hobby no incluye respaldos de volumen: no hay datos de jugadores que proteger todavía.

## 9. Pendientes conocidos

- Ensayo de rollback: publicar `v0.1.1` y volver a `v0.1.0`, sin tags de prueba.
- Probar el ruleset de tags como actor sin bypass (intentar mover y borrar un tag `v*`, y crear uno sin ser administrador). Hoy solo se verificó la configuración.
- `BETTER_AUTH_SECRET` distinto en cada entorno, antes de fusionar el PR 2 de la fase 4 (el servidor no arranca sin él; la migración, que corre en pre-deploy, puede aplicarse aunque el despliegue falle).
- Respaldos y restauración (fase 8), incluido el registro de borrados fuera de la base.
- `VITE_API_URL`: la define el propietario en Vercel; en producción tiene efecto con el siguiente release (hoy v0.1.0).

## 10. Problemas conocidos

- **"Wait for CI" de Railway** necesita que se acepten los permisos actualizados de la app de GitHub de Railway en `github.com/settings/installations`. Mientras no se aceptaron, los push a `main` no disparaban deploys de staging, ni siquiera se registraba un deploy SKIPPED.
- **Al agregar un dominio en el dashboard de Vercel, escribe el nombre completo** (`staging.memo-clash.eyasser-batas.dev`). Escribir solo `staging.memo-clash` creó un dominio inválido en el proyecto, que hubo que quitar con `vercel api /v9/projects/yb-memory-game/domains/<nombre> -X DELETE --scope yasser-batas-projects`.
- **Dominio asociado a una rama:** devuelve `DEPLOYMENT_NOT_FOUND` hasta que esa rama recibe un nuevo deployment en Vercel.
