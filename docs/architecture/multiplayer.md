# Arquitectura: multijugador, historial y cuentas

Estado: aprobada (2026-12-10), tras revisar y aceptar los 19 ADR uno por uno. Implementa [la especificación de multijugador](../specs/multiplayer.md). Cada decisión está detallada en un [ADR](../adr/README.md); si este documento y un ADR difieren, manda el ADR.

## Decisiones

Resumen; el detalle y las opciones descartadas están en los ADR 0001–0019.

| Tema | Decisión | Por qué |
|---|---|---|
| Repositorio | Monorepo con pnpm workspaces dentro del repo actual (`memory_game`). | Frontend y servidor comparten las reglas del juego y los tipos del protocolo; se conserva el historial git y el remoto. |
| Frontend | Sigue en Vercel, con *Root Directory* `apps/web`. | Sin cambios de plataforma; se conservan los previews. |
| Servidor | Node 24 + TypeScript, Fastify (HTTP) + Socket.IO (tiempo real), en Railway con Docker. | Socket.IO trae salas, reconexión y *acks*; Fastify es ligero y tipado. |
| Base de datos | Postgres en Railway, con Drizzle ORM y migraciones de `drizzle-kit`. | SQL tipado, migraciones versionadas en el repo. |
| Autenticación | Better Auth en el servidor: plugin anónimo (invitados), Google y enlace mágico por correo (Resend). | Cubre "invitado primero, cuenta después" y la vinculación que conserva el historial. |
| Autoridad | El servidor decide turnos, volteos y resultado con el mismo reducer puro que usa el cliente. | El cliente no puede hacer trampa. |
| Estado de la sala | En memoria en una sola instancia del servidor; se persiste al terminar la partida. | Simple y suficiente para empezar. Para escalar a varias instancias se agrega Redis (ver Riesgos). |

## Estructura del repo

```
memory_game/                   (repo git actual, github.com/yasskate/memory_game)
├─ apps/
│  ├─ web/                     ← el frontend actual (Vite + React), movido con git mv
│  └─ server/                  ← Fastify + Socket.IO + Better Auth + Drizzle
│     ├─ src/
│     ├─ drizzle/              ← migraciones SQL generadas
│     └─ Dockerfile
├─ packages/
│  └─ game/                    ← reglas puras, compartidas por web y server
├─ docs/
├─ docker-compose.yml          ← Postgres + server para desarrollo local
├─ package.json                ← workspaces + scripts globales
└─ tsconfig.base.json
```

- `design/cards/` se mueve a `apps/web/design/cards/`.
- `packages/game` se consume como fuente TypeScript (`"exports": "./src/index.ts"`): Vite y Vitest la compilan directamente y el servidor se empaqueta con `tsup`, que la incluye en el bundle. No hay paso de build intermedio.
- Scripts raíz: `pnpm dev` (web), `pnpm dev:server`, `pnpm test` (todos los workspaces), `pnpm verify` (tests + builds de todo).

## `packages/game`: reglas compartidas

Hoy `deck.ts` depende de Vite (`import.meta.glob` y las URLs de las imágenes). El paquete compartido no puede depender del bundler, así que se separa:

- **Las cartas solo llevan `pairId`.** La URL de la imagen la resuelve `apps/web` con su glob actual (`pairId → url`).
- **El catálogo de caras es una constante compartida** (`CARD_FACE_IDS = [1..16]`). El servidor la necesita para crear mazos. Un test en `apps/web` falla si el glob y la constante no coinciden, así que agregar una carta requiere también actualizar la constante. Es el costo de que el servidor no lea archivos de imagen.
- **`createDeck(pairCount, faceIds, random)`** y **`shuffle`** se mueven tal cual, sin la parte de imágenes.
- **El reducer solitario actual se mueve sin cambios de comportamiento** (con sus tests).
- **Nuevo `versusReducer`**, aparte del solitario para no mezclar `bestMoves` con turnos. Comparte los helpers de emparejar cartas. Estado:

```ts
interface VersusState {
  cards: GameCard[]            // pairId, isFaceUp, isMatched
  selected: number[]           // índices de las cartas volteadas en el turno
  players: [PlayerScore, PlayerScore]   // { moves, pairs } por asiento 0/1
  turn: 0 | 1
  status: 'playing' | 'resolving' | 'finished'
  result: { kind: 'win'; winner: 0 | 1 } | { kind: 'draw' } | null
}

type VersusAction =
  | { type: 'flip'; seat: 0 | 1; cardIndex: number }   // se ignora si no es su turno o la carta no es válida
  | { type: 'resolve-mismatch' }                       // voltea de nuevo las cartas y pasa el turno
  | { type: 'forfeit'; seat: 0 | 1 }
```

- El primer turno lo sortea quien crea el estado inicial (el servidor), así que el reducer sigue sin llamar a `Math.random`.
- Los tests cubren: acierto repite turno, fallo pasa turno, voltear fuera de turno se ignora, conteo de movimientos por jugador, victoria, empate y abandono.
- `MISMATCH_DELAY_MS` (hoy 900 ms en `useGame.ts`) pasa al paquete para que el servidor y el modo solitario usen el mismo valor.

## Servidor

### Partida en tiempo real

1. El cliente manda la intención (`card:flip { cardIndex }`); nunca manda el estado.
2. El servidor aplica `versusReducer`. Si cambió algo, emite a ambos `room:state` con el estado completo y un número `version`. Las cartas son 32 como máximo, así que mandar el estado completo es barato y hace trivial la reconexión.
3. En `resolving`, el servidor programa `resolve-mismatch` tras `VERSUS_MISMATCH_DELAY_MS` (2000 ms; ADR-0004).
4. **Información oculta.** El estado que se envía es una proyección (`toBoardView`): un arreglo en el orden del mazo, donde cada carta es `{ state: 'down' }`, `{ state: 'up', pairId }` o `{ state: 'matched', pairId, by }` (`by` es el asiento que encontró la pareja, para que un cliente que se perdió actualizaciones coloree bien; campo aditivo, ADR-0014; es obligatorio desde la primera publicación del protocolo 1, que ningún servidor desplegado ha emitido aún), así que `pairId` solo aparece si la carta está boca arriba o emparejada. Los ids internos (`card-<pairId>-<n>`) nunca salen del servidor, porque revelan el par. Sin esto, cualquiera podría ver el tablero completo desde las herramientas de desarrollo.

### Protocolo, sala y ciclo de vida

El detalle normativo está en **ADR-0011**:
- cola por sala;
- propiedad de las partidas por instancia;
- admisión atómica;
- generaciones de conexión;
- pausa y plazos;
- comandos con `matchId` y confirmación;
- revancha;
- el contrato completo de `RoomView`;
- persistencia al empezar y al terminar.

La compatibilidad entre versiones de web y servidor está en **ADR-0014**. Resumen de eventos:

| Dirección | Evento | Uso |
|---|---|---|
| cliente → servidor | `room:join` | entrar o volver a un reto, con *ack* (`ok`, `not-found`, `expired`, `full`) |
| cliente → servidor | `card:flip` | `{ matchId, cardIndex }`, con *ack* |
| cliente → servidor | `rematch:request` / `rematch:respond` | pedir o responder la revancha (`matchId`, `offerId`) |
| cliente → servidor | `room:leave` | abandonar (`matchId`) |
| servidor → cliente | `room:state` | el `RoomView` completo en cada cambio |
| servidor → cliente | `opponent:presence`, `rematch:offered`, `match:finished` | avisos; todo se puede reconstruir con `room:state` |

**Transporte y admisión (fase 5, PR 5).** `apps/server/src/socket/`: `handshake.ts` (interruptor, `Origin`, versión, catálogo y sesión), `admission.ts` (`admit` y `claimStart` transaccionales con el orden de bloqueos de `cleanup/deleteGuest.ts`), `rooms.ts` (cola por sala y generaciones por asiento en memoria) y `realtime.ts` (eventos con zod antes de actuar). `room:join` de la misma conexión y asiento es idempotente y responde un `room:state` nuevo; otra conexión del mismo asiento reemplaza a la anterior (`connection:replaced`, luego se cierra) y las desconexiones de generaciones viejas se ignoran. `room:leave` en una sala en espera libera la reserva del invitado; el creador solo se desconecta. El volteo, la revancha y `leave` en partida son costuras para los PR 6 y 7.

`moved` (la sala en espera la sirve otro proceso; lleva `retryAfterSeconds`) forma parte del protocolo 1 desde su primera publicación: ningún cliente desplegado ha usado todavía el protocolo de sockets, así que no hay compatibilidad que mantener (ADR-0014).

**Propiedad de salas en espera (fase 5, PR 5b).** Concesión en Postgres (`owner_instance` + `lease_expires_at`, migración `0005`): adquirida o renovada en la transacción de admisión bajo el bloqueo de la partida, de 60 s, renovada por el latido de 20 s (ADR-0021), devuelta al vaciarse la sala o en `SIGTERM`. Un proceso sin concesión no publica (el `UPDATE` de `state_version` se condiciona al dueño), no admite (`moved` con `retryAfterSeconds`; el cliente reintenta por una conexión nueva) y no inicia (`claimStart` exige la concesión); además deja de emitir 10 s antes del vencimiento que calculó. **Riesgo residual:** un proceso detenido más allá de ese plazo entre la comprobación y el envío podría emitir una instantánea de presencia de una sala en espera; solo afecta a la presencia, y el siguiente estado la corrige. Los cambios HTTP llegan al dueño por `LISTEN/NOTIFY` (`socket/notifier.ts`), con el latido como red de seguridad.

**Partida en curso (fase 5, PR 6a).** `apps/server/src/socket/match.ts`: el estado de juego (`versusReducer`), el tiempo (900 ms, gracia, inactividad, duración sin pausas) y el guardado del resultado antes de anunciarlo; `rooms.ts` proyecta el tablero con `toBoardView` y `serializeRoomView` sigue siendo la única salida. Reloj, planificador y azar son inyectables.

**Ciclo de vida de la instancia (fase 5, PR 6b) y el sueño de staging.** ADR-0011 pide barrer los dueños muertos al arrancar y cada minuto; ADR-0016 quiere que staging duerma sin jugadores. Se concilian así: al arrancar se hace **un** barrido sin condiciones (una sola consulta no mantiene despierto a staging), y después el barrido (y el latido) corren cada minuto (20 s) **solo mientras el proceso tiene sockets conectados, salas o partidas**; un proceso ocioso no hace más consultas. El latido va en su propia sentencia corta y la renovación de las concesiones tiene un tope (`lock_timeout`): una sala bloqueada nunca retrasa el siguiente latido, y si no se renueva, el cercado de ADR-0021 detiene sus publicaciones al vencer. Los jugadores de un dueño muerto se reconectan a la instancia que sobrevive, que con ellos queda activa y barre en su siguiente minuto (el cliente espera con `moved`); la limpieza diaria (ADR-0017) es el respaldo final. La fila de `server_instances` es el punto de coordinación: toda escritura de `owner_instance` (admisión, inicio) la refresca en la misma transacción, antes de bloquear la partida; el barrido bloquea primero las instancias muertas (`for update`) y solo cancela las partidas de esas, de modo que un latido que llega primero se ve y uno que llega después espera. El dueño que pierde así una partida lo descubre en su siguiente latido y avisa a los jugadores. Los tres caminos que cancelan (el minuto de cada instancia, una entrada que encuentra un dueño ya pasado de los 2 minutos, y la limpieza diaria) usan la misma función con bloqueo (`cleanup/ownerSweep.ts`). Un jugador que vuelve a una partida de un dueño aún no barrible recibe `moved` con el tiempo que falta (el cliente espera hasta 3 minutos como máximo); si ya es barrible, la entrada barre y le muestra el estado `owner-lost`. Un participante autenticado que entra a una partida terminada (finalizada, cancelada, vencida) la ve en solo lectura; los demás reciben el error de siempre. En `SIGTERM` el cierre espera, hasta 10 s, las cancelaciones y publicaciones (con sus reintentos), incluidos el inicio en curso y el guardado de un resultado; pasado ese límite lo registra y cierra igual, y el barrido de otra instancia es el respaldo.

**Revancha (fase 5, PR 7).** `match.ts` guarda la oferta (id, vencimiento de 30 s, temporizador) en la partida terminada que sigue en memoria y `admission.createRematch` crea la sucesora de forma idempotente; la web no cambia: ya sigue `rematch.state = 'accepted'` y `rematch:started`.

**La revancha y la regla 18 (lectura).** La oferta vive en la partida terminada que el proceso dueño conserva en memoria 5 minutos (se prolonga mientras una oferta siga abierta). Volver a una partida terminada por otro proceso, o después de la retención, equivale a "alguien salió": la regla 18 acaba con la posibilidad de revancha, así que la vista dice `rematch.state = 'unavailable'` (la web oculta el botón y sugiere crear un reto nuevo), salvo que ya exista la sucesora (entonces `accepted` con su código). No hay ofertas entre procesos.

**Refinamientos aditivos de `RoomView` (ADR-0011, sección 8), fase 5 PR 1:**

- `summary: { durationMs, totalMoves } | null`: duración y movimientos totales al terminar.
- `startBlockedReason: 'catalog-insufficient' | null`: las cartas comunes no alcanzan para la dificultad (ADR-0014).
- `deadlines.inactivityWarningAt`: momento del aviso de inactividad, junto a `inactivityForfeitAt`.
- `rematch` es una unión por `state`: `offered` exige `offerId`, `offeredBy` y `deadlines.rematchExpiresAt`; `accepted` exige `next: { matchId, code }` (nunca nulo); los demás estados no llevan datos. Con la revancha aceptada, un cliente que no recibió `rematch:started` recupera la sucesora desde el estado. Los *acks* de `rematch:request` y `rematch:respond` devuelven también `next`.
- Los *acks* `quota-exceeded` y `rate-limited` llevan el límite aplicado, igual que los errores HTTP (ADR-0018).
- Los *acks* de revancha también pueden responder `quota-exceeded`: al aceptar o cruzar solicitudes, el servidor (PR 7) debe comprobar las cuotas de ambas identidades.
- El servidor siempre emite `serializeRoomView(view)`, que valida y elimina campos desconocidos; una carta boca abajo con `pairId` lanza error. Las cartas ignoran campos nuevos desconocidos para no romper clientes viejos (ADR-0014).

```
waiting ──(ambos conectados)──▶ playing ⇄ paused ──(tablero completo)──▶ finished
   │                              │   │
   │ 24 h sin empezar             │   └─(gracia vencida / room:leave)──▶ finished (forfeit)
   ▼                              ▼
expired               cancelled (server-update, both-absent, owner-lost, persistence-failure)
```

### API HTTP

| Método y ruta | Uso |
|---|---|
| `/api/auth/*` | Better Auth: sesión anónima, Google, enlace mágico, vinculación. |
| `POST /api/matches` | Crea un reto `{ difficulty }` y devuelve `{ code, url }`. |
| `GET /api/matches/:code` | Vista previa para el invitado: apodo del retador, dificultad y disponibilidad. |
| `POST /api/solo-results` | Recibe en lote las partidas en solitario pendientes. |
| `GET /api/me/history?cursor=` | Historial paginado, ordenado por fecha. |
| `GET /api/me/opponents` | Rivales con victorias, derrotas, empates y racha actual. |
| `GET /api/nicknames/:nickname/availability` | Disponibilidad orientativa de un apodo (ADR-0009). |
| `PATCH /api/me` | Cambiar el apodo. |
| `DELETE /api/me` | Borrar la cuenta (ADR-0017). |
| `GET /health` | *Healthcheck* para Railway. |

Todas las rutas de la API, salvo `/health` y `/api/auth/*`, exigen la cabecera `X-Protocol-Version` (ADR-0014) y aplican los límites de ADR-0018.

El código de invitación es aleatorio de 10 caracteres base62, y el link es `https://memo-clash.eyasser-batas.dev/r/<code>`.

### Modelo de datos

El detalle está en **ADR-0012**: tablas `matches`, `match_players` y `server_instances`, más las de Better Auth con la columna `nickname`. También define el registro de partidas en solitario (solo victorias con identidad, idempotentes por `client_game_id`), el historial paginado y el cálculo de estadísticas y rachas (un empate corta la racha). El borrado y la anonimización están en ADR-0017, y la vinculación de cuentas en ADR-0008.

## Frontend (`apps/web`)

- **Rutas.** `/` (solitario actual), `/r/:code` (entrar a un reto), `/history`. Se agrega `react-router`, y Vercel necesita un `vercel.json` con *rewrite* de todas las rutas a `index.html`.
- **Identidad.** Al crear o aceptar el primer reto, se pide el apodo y se crea la sesión anónima. El modo solitario no la exige.
- **Partidas en solitario y el historial.** Si hay identidad, cada victoria en solitario se manda a `POST /api/solo-results`. Si no hay conexión, se guarda en una cola en `localStorage` (a través de `progressStorage`, que sigue siendo el único módulo que toca `localStorage`) y se reenvía después.
- **Hook nuevo `useVersusGame(code)`.** Maneja el socket, se suscribe a `room:state` y renderiza con el mismo `Board`. El reducer no corre en el cliente en modo versus; solo se muestra lo que manda el servidor, con un estado visual de "volteando" mientras llega la respuesta (ADR-0004). Envía `PROTOCOL_VERSION` en el *handshake* y, si el servidor la rechaza, pide recargar la página (ADR-0014). El *hook* solitario `useGame` no cambia.
- **Compartir.** `navigator.share` cuando existe, links `https://wa.me/?text=…` y `https://t.me/share/url?url=…`, y "copiar link" con `navigator.clipboard`.
- **Vista previa en WhatsApp.** Etiquetas Open Graph genéricas en `index.html`. Una vista previa por reto (con el nombre del retador) requeriría renderizado en servidor y queda fuera del alcance.
- **Textos.** Todos los nuevos van en `translations.ts`, en es y en.

## Docker y desarrollo local

`docker-compose.yml` en la raíz:

- `db`: Postgres (imagen alpine, misma versión mayor que el de Railway; ADR-0006) con un volumen persistente.
- `server`: se construye con `apps/server/Dockerfile` y depende de `db`.
- El frontend corre en el host con `pnpm dev`, para conservar el HMR de Vite sin complicaciones de volúmenes.

`apps/server/Dockerfile` (contexto de build: la raíz del repo), multi-stage:

1. **deps**: `node:24.11-alpine`; copia `pnpm-lock.yaml`, `pnpm-workspace.yaml` y los `package.json` de la raíz, de `apps/server` y de `packages/game`; ejecuta `pnpm install --frozen-lockfile --filter @memory-game/server...`.
2. **build**: copia el código y ejecuta `tsup`, que empaqueta el servidor e incluye `packages/game`.
3. **runtime**: `node:24.11-alpine` solo con el bundle (que ya incluye todas las dependencias, ADR-0006) y las migraciones; usuario sin privilegios; `CMD ["node", "dist/index.js"]`.

Un `.dockerignore` excluye `node_modules`, `apps/web`, `coverage` y `dist`.

## Deploy

### Railway (servidor + Postgres)

Hay dos entornos, `staging` y `production`, cada uno con su Postgres y su servidor; el detalle de ramas, dominios y pasos manuales está en ADR-0016. Lo siguiente aplica a ambos.

- **Servicio Postgres**: el Postgres administrado de Railway, uno por entorno.
- **Servicio `server`**: desde el repo de GitHub, construido con `apps/server/Dockerfile`, con *healthcheck* en `/health`, migraciones de Drizzle antes de cada deploy, redeploy solo cuando cambian `apps/server/**`, `packages/game/**`, `pnpm-lock.yaml` u otros archivos de build (ADR-0016), y una sola réplica (ver Riesgos).
- **Configuración como código** en `.railway/railway.ts` (Infrastructure as Code de Railway). No se usa `railway.json`, que está obsoleto (ADR-0016).
- Variables de entorno:

| Variable | Valor |
|---|---|
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
| `BETTER_AUTH_SECRET` | secreto aleatorio |
| `BETTER_AUTH_URL` | URL pública del servidor |
| `WEB_ORIGIN` | URL del frontend (CORS y destino de los redirects) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | credenciales OAuth |
| `RESEND_API_KEY`, `EMAIL_FROM` | envío del enlace mágico |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | solo en el servicio de respaldos de producción (ADR-0017) |
| `HEALTHCHECK_URL` | aviso de Healthchecks.io, uno por tarea programada (ADR-0018) |

### Vercel (frontend)

- *Root Directory*: `apps/web`. Vercel detecta el workspace e instala desde la raíz.
- Variable `VITE_API_URL` con la URL del servidor.
- El *Root Directory* se cambia en el dashboard **en el mismo momento** en que se hace merge de la reestructura del repo; si no, el deploy se rompe.
- Opcional: un *Ignored Build Step* para no redesplegar cuando solo cambia `apps/server`.

## Riesgos y temas abiertos

1. **Cookies entre dominios (resuelto).** `*.vercel.app` y `*.up.railway.app` son sitios distintos, y Safari bloquearía la cookie de sesión. Se usan subdominios de `eyasser-batas.dev`:
   - Frontend (Vercel): `memo-clash.eyasser-batas.dev`.
   - Servidor (Railway): `api.memo-clash.eyasser-batas.dev`.

   Al compartir el dominio registrable, las peticiones entre ambos son *same-site* y la cookie de sesión (`SameSite=Lax`, `Secure`, `HttpOnly`) viaja sin problema. La cookie se emite sin atributo `Domain`, así que queda limitada al host del API y no se comparte con otros sitios del dominio. El frontend llama con `credentials: 'include'` y el servidor responde CORS con credenciales solo para `WEB_ORIGIN`. Como `.dev` exige HTTPS, ambos subdominios usan los certificados automáticos de Vercel y Railway. Los previews de Vercel (`*.vercel.app`) no comparten sitio con el API, así que el multijugador solo funciona completo en el dominio propio o en local.
2. **Una sola instancia.** El estado de las salas vive en memoria, así que no se puede escalar horizontalmente sin agregar Redis. Para esta escala no hace falta todavía (ADR-0011).
3. **Deploys a mitad de partida.** Cancelan las partidas en curso de la instancia vieja, con aviso a los jugadores (ADR-0011).
4. **Abuso.** Cuotas y límites de frecuencia desde la fase 5 (ADR-0018).
5. **Credenciales pendientes.** Proyecto de Google OAuth (redirect a `https://api.memo-clash.eyasser-batas.dev/api/auth/callback/google`), cuenta de Resend con `eyasser-batas.dev` verificado para enviar el correo, y los registros DNS (CNAME) de ambos subdominios.

## Plan de implementación

Cada fase es un PR que deja todo funcionando y pasa `pnpm verify` (y CI desde la fase 3).

1. ✅ **Monorepo** (PR #14, ADR-0001). Pendiente: migrar de Yarn 1 a pnpm en un PR propio, antes de retomar la fase 3.
2. ✅ **`packages/game`**: reglas compartidas, `versusReducer`, protocolo y catálogo de cartas (PR #15, ADR-0004, ADR-0013).
3. **Servidor base e infraestructura** (retoma el borrador del PR #16; Node 24 en el PR #17).
   - Fastify con `/health`, Drizzle con la primera migración (`matches`, `match_players`), Dockerfile y docker-compose.
   - CI con GitHub Actions (ADR-0015).
   - Entornos `staging` y `production` en Railway, con sus dominios (ADR-0016).
4. **Identidad de invitado** (ADR-0007, ADR-0009, ADR-0010, ADR-0019).
   - Better Auth con el plugin anónimo, columna `nickname` y FK de las tablas de partidas.
   - CORS con credenciales y cookies en los subdominios ya configurados.
   - Validación de entradas y logs (ADR-0018), y versión del protocolo (ADR-0014).
   - En el frontend: pedir el apodo y crear la sesión.
5. **Retos y sala** (ADR-0005, ADR-0011, ADR-0018).
   - `POST/GET /api/matches`, Socket.IO, ciclo de vida, presencia, pausa, reconexión y revancha.
   - Persistencia del inicio y del resultado de cada partida.
   - Cuotas y límites de frecuencia.
   - En el frontend: `/r/:code`, `useVersusGame`, compartir y anuncios accesibles.
   - Tests de integración con `socket.io-client` contra Postgres, incluidas las carreras de ADR-0011.
6. **Historial y rachas** (ADR-0012): endpoints de historial y rivales, partidas en solitario con identidad, pantalla `/history`, duración de las partidas y récord de partida más rápida en solitario.
7. **Cuentas** (ADR-0008, ADR-0009). Empieza con la prueba de concepto de Better Auth que exige ADR-0008; después, Google, enlace mágico, vinculación con cuenta nueva y manejo de cuenta existente.
8. **Datos y operación** (ADR-0017, ADR-0018): limpieza programada, borrado de cuenta, respaldos con ensayo de restauración, monitoreo mínimo y alertas.
