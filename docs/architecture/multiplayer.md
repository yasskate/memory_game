# Arquitectura: multijugador, historial y cuentas

Estado: propuesta (2026-12-07), revisada el 2026-12-08. Implementa [la especificación de multijugador](../specs/multiplayer.md). Cada decisión está detallada en un [ADR](../adr/README.md); si este documento y un ADR difieren, manda el ADR.

## Decisiones

Resumen; el detalle y las opciones descartadas están en los ADR 0001–0018.

| Tema | Decisión | Por qué |
|---|---|---|
| Repositorio | Monorepo con yarn workspaces dentro del repo actual (`memory_game`). | Frontend y servidor comparten las reglas del juego y los tipos del protocolo; se conserva el historial git y el remoto. |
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
- Scripts raíz: `yarn dev` (web), `yarn dev:server`, `yarn test` (todos los workspaces), `yarn verify` (tests + builds de todo).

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
3. En `resolving`, el servidor programa `resolve-mismatch` tras `MISMATCH_DELAY_MS`.
4. **Información oculta.** El estado que se envía es una proyección (`toBoardView`): un arreglo en el orden del mazo, donde cada carta es `{ state: 'down' }` o `{ state: 'up' | 'matched', pairId }`, así que `pairId` solo aparece si la carta está boca arriba o emparejada. Los ids internos (`card-<pairId>-<n>`) nunca salen del servidor, porque revelan el par. Sin esto, cualquiera podría ver el tablero completo desde las herramientas de desarrollo.

### Protocolo Socket.IO

La conexión se autentica con la sesión de Better Auth en el *handshake*. Los tipos de los eventos viven en `packages/game/src/protocol.ts`.

| Dirección | Evento | Datos |
|---|---|---|
| cliente → servidor | `room:join` | `{ code }`, con *ack* `{ ok } \| { error: 'not-found' \| 'expired' \| 'full' }` |
| cliente → servidor | `card:flip` | `{ cardIndex }` |
| cliente → servidor | `rematch:request` / `rematch:respond` | `{}` / `{ accept }` |
| cliente → servidor | `room:leave` | `{}`; abandono inmediato |
| servidor → cliente | `room:state` | `RoomView`: proyección del tablero, jugadores (apodo, movimientos, pares), turno, estado, `version` |
| servidor → cliente | `opponent:presence` | `{ connected, graceEndsAt? }` |
| servidor → cliente | `match:finished` | resultado final y razón (`completed` \| `forfeit`) |
| servidor → cliente | `rematch:offered` / `rematch:started` | `{}` / `{ code }` |

### Ciclo de vida de una sala

```
waiting ──(entra el invitado)──▶ playing ──(tablero completo)──▶ finished
   │                               │
   │ 24 h sin invitado             │ 60 s desconectado / room:leave
   ▼                               ▼
expired                        finished (forfeit)
```

- La invitación se guarda en Postgres al crearse, así que el link sobrevive a reinicios del servidor. La expiración se revisa al intentar entrar; no hace falta un cron.
- La partida en curso vive en memoria. Si el servidor se reinicia a mitad de partida, esta queda `cancelled` y no cuenta en el historial. Para evitar cortes, Railway mantiene la instancia vieja hasta que la nueva está sana; aun así, las salas activas de la vieja se pierden.
- Al desconectarse un jugador, se inicia un temporizador de 60 s; si vuelve (`room:join` con el mismo código), recibe el `room:state` actual.
- La revancha crea una partida nueva con los mismos dos jugadores y un nuevo sorteo de turno.
- Si el invitado llega y el retador no está, el invitado ve un aviso con cuenta regresiva de 1 minuto; si el retador no vuelve, puede seguir esperando o crear su propio reto, sin registrar resultado (ADR-0011).

### API HTTP

| Método y ruta | Uso |
|---|---|
| `/api/auth/*` | Better Auth: sesión anónima, Google, enlace mágico, vinculación. |
| `POST /api/matches` | Crea un reto `{ difficulty }` y devuelve `{ code, url }`. |
| `GET /api/matches/:code` | Vista previa para el invitado: apodo del retador, dificultad y disponibilidad. |
| `POST /api/solo-results` | Recibe en lote las partidas en solitario pendientes. |
| `GET /api/me/history?cursor=` | Historial paginado, ordenado por fecha. |
| `GET /api/me/opponents` | Rivales con victorias, derrotas, empates y racha actual. |
| `GET /health` | *Healthcheck* para Railway. |

El código de invitación es aleatorio de 10 caracteres base62, y el link es `https://memorama.eyasser-batas.dev/r/<code>`.

### Modelo de datos

Las tablas `user`, `session`, `account` y `verification` las genera Better Auth (`user.isAnonymous` distingue a los invitados). El apodo vive en una columna propia, `user.nickname`, porque Google llena `user.name` con el nombre real (ADR-0009).

```
matches
  id               uuid pk
  code             text unique null      -- solo partidas versus
  mode             'solo' | 'versus'
  difficulty       'easy' | 'medium' | 'hard'
  status           'waiting' | 'playing' | 'finished' | 'expired' | 'cancelled'
  created_by       user.id
  created_at, expires_at, started_at, finished_at
  total_moves      int null
  end_reason       'completed' | 'forfeit' | null
  rematch_of       matches.id null

match_players
  match_id         matches.id
  user_id          user.id null          -- nulo si el jugador fue borrado (ADR-0017)
  seat             0 | 1
  nickname         text                  -- apodo al momento de jugar
  moves            int
  pairs            int
  outcome          'win' | 'loss' | 'draw' | null   -- null en solitario
  pk (match_id, seat); index (user_id, match_id)
```

- **Ganador y perdedor** salen de `match_players.outcome`. **Movimientos totales** es `matches.total_moves`.
- **Estadísticas por rival**: unir `match_players` consigo misma por `match_id` (yo vs. el otro asiento), filtrando `status = 'finished'`. La racha actual se calcula recorriendo los resultados contra ese rival del más reciente hacia atrás.
- **Llaves foráneas**: `user_id` y `created_by` nacen como texto en la fase 3; las FK hacia `user` llegan con la migración de Better Auth en la fase 4 (ADR-0012).
- **Vincular una cuenta nueva**: Better Auth avisa con el *callback* `onLinkAccount` (anónimo → cuenta). Ahí se reasignan `match_players.user_id` y `matches.created_by` del usuario anónimo al definitivo, en una transacción.
- **Cuenta que ya existe**: no se fusiona. Se avisa al jugador cuántas partidas de invitado no se transferirán y elige entre iniciar sesión o seguir como invitado (ADR-0008).
- **Partidas en solitario**: se registran solo si el jugador ya tiene identidad (ADR-0012).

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

- `db`: `postgres:17-alpine` con un volumen persistente.
- `server`: se construye con `apps/server/Dockerfile` y depende de `db`.
- El frontend corre en el host con `yarn dev`, para conservar el HMR de Vite sin complicaciones de volúmenes.

`apps/server/Dockerfile` (contexto de build: la raíz del repo), multi-stage:

1. **deps**: `node:24.11-alpine`; copia `package.json` de la raíz, de `apps/server` y de `packages/game`, más `yarn.lock`; ejecuta `yarn install --frozen-lockfile`.
2. **build**: copia el código y ejecuta `tsup`, que empaqueta el servidor e incluye `packages/game`.
3. **runtime**: `node:24.11-alpine` solo con el bundle (que ya incluye todas las dependencias, ADR-0006) y las migraciones; usuario sin privilegios; `CMD ["node", "dist/index.js"]`.

Un `.dockerignore` excluye `node_modules`, `apps/web` (salvo su `package.json`, que yarn necesita para resolver el workspace), `coverage` y `dist`.

## Deploy

### Railway (servidor + Postgres)

Hay dos entornos, `staging` y `production`, cada uno con su Postgres y su servidor; el detalle de ramas, dominios y pasos manuales está en ADR-0016. Lo siguiente aplica a ambos.

- **Servicio Postgres**: el Postgres administrado de Railway, uno por entorno.
- **Servicio `server`**: desde el repo de GitHub, construido con `apps/server/Dockerfile`, con *healthcheck* en `/health`, migraciones de Drizzle antes de cada deploy, redeploy solo cuando cambian `apps/server/**`, `packages/game/**` o `yarn.lock`, y una sola réplica (ver Riesgos).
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

### Vercel (frontend)

- *Root Directory*: `apps/web`. Vercel detecta el workspace e instala desde la raíz.
- Variable `VITE_API_URL` con la URL del servidor.
- El *Root Directory* se cambia en el dashboard **en el mismo momento** en que se hace merge de la reestructura del repo; si no, el deploy se rompe.
- Opcional: un *Ignored Build Step* para no redesplegar cuando solo cambia `apps/server`.

## Riesgos y temas abiertos

1. **Cookies entre dominios (resuelto).** `*.vercel.app` y `*.up.railway.app` son sitios distintos, y Safari bloquearía la cookie de sesión. Se usan subdominios de `eyasser-batas.dev`:
   - Frontend (Vercel): `memorama.eyasser-batas.dev`.
   - Servidor (Railway): `api.memorama.eyasser-batas.dev`.

   Al compartir el dominio registrable, las peticiones entre ambos son *same-site* y la cookie de sesión (`SameSite=Lax`, `Secure`, `HttpOnly`) viaja sin problema. La cookie se emite sin atributo `Domain`, así que queda limitada al host del API y no se comparte con otros sitios del dominio. El frontend llama con `credentials: 'include'` y el servidor responde CORS con credenciales solo para `WEB_ORIGIN`. Como `.dev` exige HTTPS, ambos subdominios usan los certificados automáticos de Vercel y Railway. Los previews de Vercel (`*.vercel.app`) no comparten sitio con el API, así que el multijugador solo funciona completo en el dominio propio o en local.
2. **Una sola instancia.** El estado de las salas vive en memoria, así que no se puede escalar horizontalmente sin agregar Redis (adaptador de Socket.IO y estado de las salas). Para esta escala no hace falta todavía.
3. **Reinicios a mitad de partida.** Cancelan las partidas en curso (ver Ciclo de vida).
4. **Abuso.** Límite de peticiones (`@fastify/rate-limit`) para crear retos y sesiones anónimas. Además, se limpian periódicamente los usuarios anónimos sin partidas.
5. **Credenciales pendientes.** Proyecto de Google OAuth (redirect a `https://api.memorama.eyasser-batas.dev/api/auth/callback/google`), cuenta de Resend con `eyasser-batas.dev` verificado para enviar el correo, y los registros DNS (CNAME) de ambos subdominios.

## Plan de implementación

Cada fase es un PR que deja todo funcionando y pasa `yarn verify` (y CI desde la fase 3).

1. ✅ **Monorepo** (PR #14, ADR-0001).
2. ✅ **`packages/game`**: reglas compartidas, `versusReducer`, protocolo y catálogo de cartas (PR #15, ADR-0004, ADR-0013).
3. **Servidor base e infraestructura** (retoma el borrador del PR #16; Node 24 en el PR #17).
   - Fastify con `/health`, Drizzle con la primera migración (`matches`, `match_players`), Dockerfile y docker-compose.
   - CI con GitHub Actions (ADR-0015).
   - Entornos `staging` y `production` en Railway, con sus dominios (ADR-0016).
4. **Identidad de invitado** (ADR-0007, ADR-0009, ADR-0010).
   - Better Auth con el plugin anónimo, columna `nickname` y FK de las tablas de partidas.
   - CORS con credenciales y cookies en los subdominios ya configurados.
   - Validación de entradas y logs (ADR-0018), y versión del protocolo (ADR-0014).
   - En el frontend: pedir el apodo y crear la sesión.
5. **Retos y sala** (ADR-0005, ADR-0011).
   - `POST/GET /api/matches`, Socket.IO, ciclo de vida, presencia, reconexión y revancha.
   - En el frontend: `/r/:code`, `useVersusGame` y compartir.
   - Tests de integración con `socket.io-client` contra Postgres.
6. **Historial y rachas** (ADR-0012): persistir resultados, endpoints de historial y rivales, partidas en solitario con identidad y pantalla `/history`.
7. **Cuentas** (ADR-0008, ADR-0009): Google, enlace mágico, vinculación con cuenta nueva y manejo de cuenta existente.
8. **Datos y endurecimiento** (ADR-0017): limpieza programada, borrado de cuenta, respaldos, límites de peticiones y pruebas de reconexión y abandono.
