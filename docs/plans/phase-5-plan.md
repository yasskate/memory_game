# Plan de implementación: fase 5 — retos y sala

- Estado: aprobado (2026-12-15), con los ajustes de la ronda 1 del orquestador.
- Autor: Codex `gpt-6.1-terra` (planificador). Revisión: sesión orquestadora.
- **La sección "Ajustes de la ronda 1 de revisión", al final, prevalece sobre el resto del plan.**

## Objetivo y alcance

Entregar retos 1 contra 1 por invitación: creación, enlace compartible, vista previa, sala en tiempo real, partida autoritativa, presencia, reconexión, revancha y persistencia del inicio y resultado. Conectar la identidad de invitado existente y el formulario de apodo a estos flujos.

La web incorporará la pantalla de inicio con modos, el marcador 1v1 y el chip de apodo del sistema de diseño. El modo solitario seguirá disponible sin identidad ni API.

Antes de publicar el multijugador se implementará el borrado de invitados inactivos, según el ajuste aprobado del plan de fase 4. Se incluyen cuotas, límites de frecuencia, validación, pruebas de integración con Postgres y Socket.IO, y verificación manual en staging.

Quedan para fases posteriores la vinculación de cuentas, el historial y las estadísticas visibles, la sincronización de resultados solo, el banner de la tercera partida, el borrado solicitado desde la app y los respaldos con su restauración. La reaplicación de borrados tras restaurar corresponde a fase 8, antes de habilitar esos respaldos. La persistencia versus de esta fase debe conservar los datos necesarios para el historial futuro.

## Estado de partida

- `main` está limpio. El núcleo `packages/game/src/versus.ts` ya implementa turnos, aciertos, fallos, empate, abandono y `toBoardView`; el servidor debe usarlo como autoridad.
- `packages/game/src/protocol.ts` contiene `PROTOCOL_VERSION = 1` y tipos preliminares, pero aún no el contrato completo de ADR-0011 ni esquemas zod para los eventos de sala. `timing.ts` ya define el fallo, la gracia y las 24 horas.
- `apps/server/src/db/schema.ts` ya contiene partidas, asientos, dueños, causas, `rematch_of` único y `deletion_log`. Las migraciones actuales llegan a `0001_better_auth_schema.sql`.
- `apps/server/src/cleanup/tasks.ts` vence retos y cancela partidas huérfanas, pero no borra invitados inactivos. La autenticación, la validación de origen y la versión HTTP existen.
- `apps/web/src/identity/` y `components/nicknameForm/` están probados, pero `App.tsx` solo muestra solitario. `Board` y `Card` reciben `GameCard`, con información que no debe inventarse para una carta oculta de versus.
- Staging y producción están separados. El usuario indica que `VITE_API_URL` ya está configurada por entorno; verificar su valor efectivo y el build desplegado sin asumir que el texto anterior del plan de fase 4 sigue vigente.

## Decisiones y bloqueos

1. **Autoridad y privacidad.** El servidor reparte, aplica `versusReducer`, controla relojes y publica únicamente proyecciones `toBoardView`. Los identificadores internos y los `pairId` ocultos nunca salen por HTTP, eventos, errores ni logs.
2. **Exposición gradual.** Los PR intermedios deben quedar inertes en producción mediante una configuración de servidor cerrada por defecto que cubra rutas de retos y Socket.IO. La activación final requiere que cuotas, limpieza, persistencia y cliente estén fusionados y verificados. Las pruebas habilitan explícitamente la configuración. No confiar solo en ocultar botones.
3. **Una instancia activa por entorno.** Las salas viven en memoria. Railway puede superponer procesos durante un deploy: la base decide reservas y propiedad; un proceso nuevo no cancela partidas de uno vivo. No activar escalado horizontal. Afinidad de sesión, si se usa polling, no sustituye la propiedad de sala ni resuelve por sí sola la superposición.
4. **Retos durante despliegues.** La admisión transaccional y la propiedad deben impedir que dos procesos inicien la misma partida. Diseñar y probar una concesión de propiedad de sala en espera con vencimiento o liberación segura y reintento; no entregar un tablero o marcar `playing` desde dos dueños. Durante la superposición, una presencia conectada al proceso anterior puede aparecer ausente hasta que se reconecte, como permite ADR-0011. Si no se puede demostrar esta garantía con una sola instancia y la superposición de Railway, mantener cerrada la activación y consultar antes de cambiar la arquitectura.
5. **Persistencia antes del resultado.** Inicio y resultado se confirman en Postgres antes de anunciar el estado correspondiente. Ante tres fallos de resultado con espera creciente, cancelar por `persistence-failure`, registrar el incidente y nunca anunciar una victoria guardada. Si la base sigue indisponible, conservar el intento de cancelación hasta poder persistirlo; la recuperación por dueño perdido no debe transformar un resultado no guardado en victoria.
6. **Actividad y borrado.** Aplicar 184 días desde la actividad más reciente entre actualización de sesión y última partida, conforme a los ajustes de fase 4. Revalidar bajo bloqueo antes de borrar. La operación debe coordinarse con admisión, inicio y guardado; no borrar una identidad que acaba de recuperar actividad.
7. **Orden de bloqueos.** Para borrado y escrituras de apodo: bloqueo asesor de `nickname_key`, filas `session` y después `user`, como fija el plan de fase 4. Documentar un orden único adicional para partidas y asientos, y usarlo también en admisión, resultado y limpieza; no tomar esos bloqueos en orden inverso. Probar las carreras con transacciones reales.
8. **Versión y seguridad.** Esta es la primera publicación del protocolo 1: no hay fixture N-1 todavía. Validar versión y catálogo en handshake, cookie y `Origin`; HTTP ya exige `X-Protocol-Version` salvo sus excepciones. Aplicar ADR-0018 a logs y límites, y ADR-0019 a revocación y revalidación de sesión.
9. **Infraestructura y release.** Comprobar WebSocket, dominios, cookies, cron y aislamiento en staging. Cualquier `railway config apply` exige aprobación explícita del dueño del plan exacto. La publicación sigue `docs/operations/manual.md`; no mover `production` a mano.

## Cortes de código

Cada corte es un PR de un ingeniero **Sonnet**, en su propio worktree, con TDD: prueba que falla, implementación y limpieza. Objetivo: **≤ ~800 líneas cambiadas por PR**, incluidas pruebas y migraciones; si una estimación se desborda, dividir por responsabilidad antes de implementar, manteniendo juntas las transacciones que deben ser atómicas. Cada PR pasa `pnpm verify`, CI y revisión Codex `$code-review` según el proceso, con squash merge. Los dependientes parten de `origin/main` actualizado. Máximo tres ingenieros simultáneos.

### PR 1 — Contratos compartidos y límites temporales

- **Archivos:** `packages/game/src/protocol.ts`, `timing.ts`, `index.ts`, `protocol.test.ts`.
- Definir esquemas zod y tipos inferidos para HTTP, handshake, comandos, respuestas y errores; ampliar `RoomView` según ADR-0011 y el contrato de abajo. Mantener la proyección sin datos ocultos.
- Añadir constantes de advertencia, abandono, oferta y retención en memoria. Mantener `PROTOCOL_VERSION = 1`.
- **TDD:** `protocol.test.ts`: entradas inválidas, código base62, índices, `matchId`, límites, catálogo, errores y ausencia de `pairId` en cartas ocultas.
- **Dependencias:** ninguna. En paralelo con PR 2 y PR 3.

### PR 2 — Borrado de invitados inactivos

- **Archivos:** `apps/server/src/cleanup/tasks.ts`, nuevo `cleanup/deleteGuest.ts`, `cleanup/tasks.integration.test.ts`, `auth/nicknameLock.ts` si requiere helper compartido.
- Por lotes acotados, seleccionar invitados candidatos, bloquear y revalidar la actividad de 184 días; revocar sesiones, cancelar retos, resolver una partida activa conforme a ADR-0017, anonimizar asientos versus, borrar solo propio, anotar `deletion_log` y eliminar usuario en una operación consistente y reintentable. Purgar sesiones y verificaciones vencidas.
- Coordinar con el servidor para desconectar sockets revocados y procesar el abandono; si no existe dueño disponible, usar la recuperación de partidas huérfanas sin fabricar resultado. Ninguna escritura posterior admite una identidad borrada.
- **TDD:** `deletesInactiveGuestAndAnonymizes`, `preservesRecentlyActiveGuest`, `cleanupRacesSessionRenewal`, `cleanupRacesMatchWrite`, `repeatedCleanupIsIdempotent`, `deletionLockOrderDoesNotDeadlock`.
- **Dependencias:** ninguna para el núcleo; integrar la desconexión real al fusionar PR 6. Bloquea la activación pública.

### PR 3 — Cuotas y límites de frecuencia

- **Archivos:** `apps/server/src/limits/`, `auth/routes.ts`, migración aditiva en `apps/server/drizzle/` si se necesita almacenamiento compartido, pruebas unitarias y de integración.
- Proteger ya `POST /api/guests`: 20/h por IP. Preparar límites de crear retos, entrar, voltear y revancha; no incorporar enlaces mágicos ni solo todavía.
- Usar controles atómicos compartidos entre procesos para las cuotas por identidad y las ventanas que deban sobrevivir la superposición de deploy. Limpiar entradas vencidas; documentar el IP real de Railway y confiar en cabeceras de proxy solo con configuración verificada.
- **TDD:** ventanas y fronteras con reloj controlado, concurrencia de dos procesos, IP distinta, error tipado, limpieza y agregación de rechazos de volteos sin logs por evento.
- **Dependencias:** ninguna para el almacenamiento; integrar los tipos de PR 1 después. En paralelo con PR 1 y PR 2.

### PR 4 — HTTP de retos y reservas

- **Archivos:** `apps/server/src/matches/routes.ts`, `repository.ts`, `app.ts`, `db/schema.ts`, migración aditiva si hace falta, `matches.integration.test.ts`.
- `POST /api/matches` autentica, valida dificultad, crea código criptográfico y asiento 0; `GET /api/matches/:code` ofrece vista previa sin reservar. Añadir cancelación autenticada del creador y liberación explícita de reserva para «crear mi propio reto».
- Transacciones que serialicen por identidad y partida: máximo tres retos abiertos y una partida activa o reserva por identidad. Resolver colisiones de código con reintentos limitados. Expirar en el borde de lectura/admisión, sin esperar al cron.
- **TDD:** `previewDoesNotConsume`, `concurrentFourthChallengeRejected`, `cancelOnlyByCreator`, `expiryAt24Hours`, `reservationCountsAsActive`, `releaseReservation`, colisión de código y autorización.
- **Dependencias:** PR 1 y PR 3. Bloqueado por la configuración cerrada por defecto hasta la integración final.

### PR 5 — Transporte Socket.IO y admisión

- **Archivos:** `apps/server/src/socket/`, `app.ts`, `index.ts`, `package.json`, lockfile, `socket-auth.integration.test.ts`, `room-admission.integration.test.ts`.
- Conectar Socket.IO al servidor HTTP con `maxHttpBufferSize` de 16 KB, origen permitido, credenciales y handshake de sesión, versión y catálogo. Añadir ids de conexión sin registrar cookies, códigos ni URLs.
- Implementar cola por sala, admisión transaccional, asiento 0 del creador, asiento 1 reservado una sola vez y generaciones por asiento. Reemplazar conexión anterior con motivo `replaced`; ignorar desconexiones de generaciones viejas.
- Implementar propiedad y recuperación de salas en espera entre procesos, con prueba explícita de la superposición de deploy. Una reserva cuenta para la cuota incluso si la conexión desaparece.
- **TDD:** `twoGuestsOneSeat`, `sameIdentityCannotTakeBothSeats`, `oldDisconnectDoesNotEvictReplacement`, `twoInstancesCannotStartSameMatch`, handshake sin sesión, origen indebido, versiones y mensajes malformados.
- **Dependencias:** PR 1, PR 3 y PR 4.

### PR 6 — Inicio, juego, presencia y persistencia

- **Archivos:** `apps/server/src/rooms/room.ts`, `roomQueue.ts`, `presence.ts`, `matchPersistence.ts`, `instanceLifecycle.ts`, pruebas de integración.
- Iniciar solo con ambos presentes: intersección de catálogos suficiente, sorteo de turno y mazo, instantáneas de apodo, dueño y `started_at` en transacción. Publicar estado solo después del commit.
- Aplicar volteos con ack, resolver fallos tras 900 ms incluso durante pausa, y controlar gracia de 60 s, ausencia de ambos, abandono voluntario e inactividad a 2/3 minutos. Duración desde el primer volteo válido, excluyendo pausas, persistida como `duration_ms`.
- Guardar resultado idempotentemente antes del evento final; gestionar reintentos y fallo de persistencia. Latido cada 30 s solo con partidas activas; barrido al arranque y cada minuto de dueños sin latido por 2 minutos. `SIGTERM` deja de admitir y cancela solo partidas propias.
- Revalidar sesión cada 10 minutos y desconectar al revocarse; tratar la desconexión como presencia normal. Integrar la revocación del PR 2.
- **TDD:** `mismatchResolvesWhilePaused`, `reconnectBeforeDeadlineWinsQueue`, `bothAbsentCancels`, `leaveForfeits`, `inactivityStopsDuringPause`, `resultSavedBeforeBroadcast`, `resultRetryIsIdempotent`, `ownerLost`, `sigtermCancelsOnlyOwnedMatches`, `revokedSessionDisconnects`.
- **Dependencias:** PR 2, PR 5. Si supera el límite, separar ciclo de vida de instancia y juego en PR consecutivos sin activar el flujo hasta completar ambos.

### PR 7 — Revancha

- **Archivos:** `apps/server/src/rooms/rematch.ts`, persistencia de partidas y `rematch.integration.test.ts`.
- Oferta con `offerId` y vencimiento de 30 s; solicitudes cruzadas aceptan, desconexión o salida cancela. Crear una única sucesora con `rematch_of` único, misma dificultad, dos asientos reservados y nuevo sorteo; rechazar terceros y comandos de partida anterior.
- **TDD:** `crossedRequestsCreateOneSuccessor`, `duplicateAcceptReturnsSameMatch`, `offerExpires`, `disconnectCancelsOffer`, `staleFlipCannotAffectRematch`.
- **Dependencias:** PR 6.

### PR 8 — Cliente de transporte y estado versus

- **Archivos:** `apps/web/src/versus/matchesClient.ts`, `socketClient.ts`, `hooks/useVersusGame.ts`, pruebas, `apps/web/package.json`, lockfile.
- Implementar HTTP con credenciales y versión; socket con catálogo y reconexión. Reconstruir desde `RoomView`, comparar versiones solo dentro del mismo `matchId`, calcular desfase de reloj y limpiar listeners y temporizadores.
- Nunca almacenar comandos de juego desconectados; limpiar el estado de volteo al ack o a los 3 s. Tratar por separado `unauthorized`, `replaced`, errores de cuota y versión. Cliente nuevo reintenta cada 15 s durante un máximo de 5 minutos; cliente viejo ofrece recargar.
- **TDD:** `useVersusGame.test.tsx`: estado obsoleto, sucesora con versión reiniciada, reconexión, ack perdido, ausencia de buffer, desfase y limpieza al desmontar.
- **Dependencias:** PR 1. Puede desarrollarse en paralelo con PR 4–7 usando transporte simulado; la integración requiere PR 7.

### PR 9 — Inicio, identidad y retos

- **Archivos:** `apps/web/src/App.tsx`, `components/home/`, `components/challenge/`, `identity/`, `i18n/translations.ts`, estilos y pruebas; configuración de rutas de Vercel para `/r/:code`.
- Pantalla de modos «Solo», «Reto 1 contra 1» y «Salas: próximamente»; chip de apodo y edición mediante `NicknameForm`. Pedir identidad solo al crear o aceptar; conservar la intención original tras crearla.
- Crear y cancelar retos, vista previa y estados lleno, vencido y cancelado; compartir mediante Web Share, WhatsApp, Telegram y copiar enlace con alternativa accesible. La navegación directa y recarga de `/r/:code` deben servir la aplicación.
- **TDD:** `challengeFlow.test.tsx`: sesión existente, creación de invitado, enlace directo, copiar, compartir no disponible, cancelación, errores traducidos y solitario sin API.
- **Dependencias:** PR 1 y PR 8 para integración; componentes visuales pueden desarrollarse en paralelo con PR 5–7 mediante contratos simulados.

### PR 10 — Tablero, marcador y accesibilidad 1v1

- **Archivos:** `components/versus/`, `components/card/card.tsx` o componente de carta compartido, `styles/`, `i18n/translations.ts`, pruebas.
- Renderizar directamente `BoardCardView`: nunca fabricar `GameCard` con un `pairId` oculto. Mantener posiciones y etiquetas «Carta N, boca abajo». Marcador con `player1` para jugador local y `player2` para rival, pares, movimientos y turno; resultado con duración y movimientos totales.
- Añadir espera, pausa, reconexión, advertencias, abandono, cancelación y revancha. `aria-live="polite"` anuncia cambios relevantes y cuentas solo en 60, 30, 10 y 0; usar `aria-disabled` fuera de turno y proteger el handler. Mover foco al resultado y devolverlo al tablero al reconectar.
- **TDD:** `versusBoard.test.tsx`, `versusAccessibility.test.tsx`, `rematchFlow.test.tsx`: teclado, foco, cartas ocultas, anuncios, ambos idiomas y diseño desde 320 px.
- **Dependencias:** PR 8 y PR 9; integración real con PR 7.

### PR 11 — Integración final y activación

- **Archivos:** pruebas de extremo a extremo de servidor y web, configuración de activación, `docs/operations/manual.md`, ajustes estrictamente necesarios de integración.
- Unir todos los flujos y dejar explícito cómo habilitar el servicio por entorno. Documentar migraciones, límites, logs, suspensión de staging, despliegue y rollback. No activar producción desde el PR.
- **TDD:** partida completa con dos `socket.io-client` y Postgres desechable, carreras ADR-0011 y pruebas de seguridad con callbacks reales. Corregir discrepancias antes de activar staging.
- **Dependencias:** PR 2 y PR 4–10. Bloquea la publicación.

## Contratos compartidos

### HTTP

Todas las rutas de aplicación llevan `X-Protocol-Version`; escrituras autenticadas incluyen cookies y `Origin` permitido. Respuestas con datos de identidad o invitación: `Cache-Control: no-store`.

| Ruta | Contrato |
|---|---|
| `POST /api/matches` | `{ difficulty }` → `201 { matchId, code, url, expiresAt }`; exige identidad. `url` se construye desde `WEB_ORIGIN`, no desde `Host`. |
| `GET /api/matches/:code` | Vista previa `{ difficulty, creatorNickname, status, expiresAt }`; sin reservar asiento ni devolver tablero. `status` distingue disponible, lleno, vencido y cancelado. |
| `POST /api/matches/:code/cancel` | Solo creador y mientras `waiting`; cancelación idempotente con causa `creator-cancelled`. |
| `POST /api/matches/:code/release` | Solo invitado con reserva y mientras `waiting`; libera su asiento antes de crear otro reto. |
| `POST /api/guests` | Ruta existente; aplicar 20 creaciones/h por IP antes de la exposición pública. |

Los códigos son exactamente 10 caracteres base62; las entradas inválidas reciben `400 { error: 'invalid-request', details? }`. Usar errores tipados `unauthorized`, `not-found`, `expired`, `cancelled`, `full`, `quota-exceeded` y `rate-limited`, con el límite aplicable; `426` conserva el contrato de versión existente. Las rutas nuevas se acuerdan en PR 1 y se prueban con sus esquemas.

### Socket.IO

- Handshake `auth: { protocolVersion, cardFaceIds }`, cookie de sesión y origen válido. El catálogo se valida contra tipos y tamaño razonables; solo se reparten caras comunes a ambos clientes y conocidas por el servidor.
- Cliente: `room:join { code }`, `room:leave { matchId }`, `card:flip { matchId, cardIndex }`, `rematch:request { matchId }`, `rematch:respond { matchId, offerId, accept }`. Los comandos llevan ack tipado; el volteo devuelve `not-your-turn`, `paused`, `invalid`, `stale-match` o `rate-limited`.
- Servidor: `room:state` con vista completa personalizada y avisos `opponent:presence`, `match:finished`, `rematch:offered`, `rematch:started` y reemplazo de conexión. Los avisos son auxiliares: una reconexión reconstruye la pantalla desde `RoomView`.
- `RoomView` contiene `matchId`, `code`, dificultad, fase, causas de cancelación y abandono, tablero proyectado, jugadores con asiento, apodo, invitado, movimientos, pares y presencia, turno, asiento propio, resultado, plazos absolutos, estado de revancha, `serverNow` y `version`. Incluir duración y movimientos totales necesarios para el resultado. Un número de versión solo se compara dentro del mismo `matchId`.
- Cada handler valida zod antes de actuar; un evento inválido no modifica el estado. Los temporizadores verifican partida, fase y generación al entrar en la cola. El servidor manda en los plazos.

### Datos, cuotas y logs

- Migraciones exclusivamente aditivas, generadas desde `db/schema.ts`, con prueba desde `0001` y metadatos Drizzle. La unicidad existente de asiento, identidad por partida y `rematch_of` sigue siendo una última defensa; las cuotas necesitan además serialización por identidad.
- Cuotas: tres retos abiertos y una partida activa o reserva por identidad; diez retos/h por identidad; 20 invitados/h por IP; 30 entradas/min por IP; diez volteos/s y cinco solicitudes de revancha/min por conexión.
- Registrar `created`, `joined`, `started`, `finished`, `forfeit`, `cancelled`, reconexiones y fallos operativos con `matchId` e ids permitidos. Nunca registrar códigos de invitación, URLs completas, cookies, tokens, correos ni autorización. Los rechazos masivos de volteos se agregan por conexión y minuto.

## Pruebas

- Cada PR ejecuta `pnpm verify`; los que toquen Postgres o sockets ejecutan también `pnpm test:integration` contra el Postgres desechable del proyecto. Nunca apuntar estas pruebas a una base que deba conservarse.
- La suite de integración usa cookies reales de Better Auth y `socket.io-client`, dos clientes y, para carreras entre instancias, dos servidores conectados a la misma base. Reloj y temporizadores controlables para límites y vencimientos; no esperar minutos reales.
- Cubrir: dos invitados simultáneos; una identidad reservando dos retos; creador que vuelve; cancelación y vencimiento frente a entrada; reemplazo de pestaña y desconexión vieja; reconexión en frontera; ambos ausentes; fallo pendiente durante pausa; inactividad; salida voluntaria; solicitudes cruzadas y aceptación duplicada de revancha; comandos tardíos; propietario muerto y `SIGTERM`; escritura de resultado fallida y reintentos; borrado frente a renovación y guardado.
- Probar partida completa, empate y abandono, persistencia de movimientos, pares y duración, además de ausencia de caras ocultas en cada payload. Mantener o ampliar `versus.test.ts` si cambian reglas.
- Verificar handshake y HTTP con versión 1, ausente y futura, origen incorrecto, sesión vencida o revocada, catálogo insuficiente y mensajes mayores a 16 KB. N-1 se incorpora cuando exista una primera versión incompatible.
- Probar migración desde `0001`, imagen Docker empaquetada, cron sin secretos de auth y saneamiento de logs con rutas y callbacks reales. Comprobar que el servicio cerrado por configuración no admite retos ni sockets.

## Verificación manual en staging

| Escenario | Acción | Resultado esperado |
|---|---|---|
| Entornos y versión | Comprobar dominios, TLS, `VITE_API_URL`, `/health` y `version.json` | Web y API corresponden al commit y base de staging; producción permanece aislada. |
| Identidad | En navegador limpio, crear reto y elegir apodo; recargar y editar desde el chip | Sesión recuperada, apodo actualizado y cookie segura limitada al host del API. |
| Partida completa | Dos navegadores limpios, identidades distintas; crear, compartir y abrir `/r/:code`; jugar hasta terminar | Inicio automático, turnos y marcador correctos; resultado, duración y movimientos coinciden en ambos. Confirmar persistencia en la base de staging. |
| Compartir y ruta | Usar compartir nativo donde exista, WhatsApp, Telegram y copiar; abrir y recargar el enlace | Todos producen el enlace correcto; la ruta directa carga la app. |
| Acceso y vencimiento | Abrir con un tercer navegador; ensayar vencimiento y cancelación en datos de prueba | Tercero ve sala llena; enlaces vencidos o cancelados muestran su estado sin reservar. |
| Retador ausente | Invitar, cerrar al creador y esperar la cuenta regresiva | A los 60 s aparecen seguir esperando y crear reto propio; liberar reserva permite entrar a otro invitado. |
| Presencia | Desconectar y reconectar durante partida; repetir dejando vencer la gracia | Pausa y reanudación coherentes; al vencer, abandono guardado. Con ambos ausentes, cancelación sin resultado. |
| Pestañas y revancha | Abrir la misma identidad en otra pestaña; terminar y pedir revancha desde ambos lados | La pestaña anterior avisa reemplazo; existe una sola sucesora con los mismos jugadores. |
| Teclado y lector | Jugar una partida completa con teclado en es y en; revisar foco y anuncios | Foco visible y estable, nombres sin caras ocultas, anuncios de turno, volteos, pausa y resultado; hitos de cuenta regresiva. |
| Límites y limpieza | Usar identidades y datos de prueba controlados | Cuotas muestran mensajes traducidos; limpieza conserva activos y anonimiza solo invitados vencidos. |
| Deploy y transporte | Durante una partida de prueba, desplegar servidor en staging; comprobar WebSocket y reconexión | La partida del dueño saliente se cancela con aviso; los retos en espera sobreviven; no hay dos partidas iniciadas. |
| Logs y aislamiento | Inspeccionar eventos de prueba y un fallo | Sin códigos, cookies, tokens, correos ni URLs completas; producción no recibe datos de staging. |
| Regresión | Abrir solitario con API no configurada o inaccesible | Se puede jugar sin crear identidad; tablero y controles siguen accesibles en 320 px. |

## Definición de terminado

- PR del alcance fusionados tras revisión y CI verde; `pnpm verify` y `pnpm test:integration` pasan, incluida la prueba de imagen y migración.
- Los contratos HTTP y Socket.IO están implementados y validados en ambos extremos; las carreras de ADR-0011 y la privacidad del tablero tienen pruebas reproducibles.
- El borrado de invitados inactivos y las cuotas están activos antes de abrir el multijugador al público. No hay resultados anunciados antes de su persistencia.
- La tabla manual se completa en staging, incluida una partida entre dos navegadores limpios y un despliegue durante una partida. Se verifican Railway, Vercel, WebSocket, dominios, versiones y aislamiento.
- La publicación usa el procedimiento de release vigente y las autorizaciones aplicables. El manual recoge configuración, operación y rollback; el trabajo diferido queda identificado sin presentarlo como terminado.

## Preguntas abiertas para el usuario

1. **Activación pública:** ¿en qué momento desea publicar la fase 5 después de completar la verificación de staging? La implementación puede avanzar con el servicio cerrado por defecto.
2. **Operaciones de plataforma:** si la verificación revela que hay que cambiar configuración de Railway, se presentará el `railway config plan` exacto para aprobación antes de aplicarlo. Los dominios y la alerta de gasto se verifican según el manual y ADR-0020.
## Ajustes de la ronda 1 de revisión

Prevalecen sobre todo lo anterior.

1. **Interruptor de activación.** Variable de servidor `VERSUS_ENABLED` (`'true'` activa; cualquier otro valor o ausencia = cerrado), leída en `config.ts` y declarada en `.railway/railway.ts` con `'false'` en ambos entornos desde el PR 4. Con el interruptor cerrado, las rutas de retos responden `404` y Socket.IO rechaza el handshake. Staging se abre en el PR 11 (cambio en `railway.ts`, con `railway config plan` aprobado por el usuario); producción solo con autorización explícita del usuario después de la verificación en staging, mediante release.
2. **La web pregunta, no adivina.** Nueva ruta `GET /api/features` → `{ versus: boolean }` (sin sesión, con `X-Protocol-Version`, `Cache-Control: no-store`), en el PR 4. La pantalla de inicio muestra «Reto 1 contra 1» activo solo si hay `VITE_API_URL` **y** la API responde `versus: true`; si no, la tarjeta aparece como «Próximamente», igual que «Salas». El solitario nunca depende de esta respuesta.
3. **Sin infraestructura nueva.** Cuotas y límites viven en Postgres (tabla aditiva con ventanas y conteos atómicos, limpiada por `cleanup`); no se agrega Redis ni otro servicio. Una sola réplica por entorno.
4. **Ruta `/r/:code` en Vercel.** El PR 9 agrega a `apps/web/vercel.json` (o crea el archivo) una reescritura SPA de `/r/:code` a `index.html`, sin afectar `version.json` ni `assets/`.
5. **Diseño.** Las pantallas nuevas (inicio con modos, reto, sala, marcador, chip de apodo) siguen `docs/design/design-system.md` y el prototipo aprobado: tokens de `styles/tokens.ts`, botones de `styles/controls.ts`, `player1`/`player2` para los jugadores, nombre e inicial además del color.
6. **Paralelismo y arranque.** Arrancan ya PR 1, PR 2 y PR 3 (máximo tres ingenieros simultáneos). PR 8 arranca cuando se fusione PR 1 y queda un lugar libre. El resto sigue las dependencias del plan.
7. **Preguntas abiertas, resueltas con los valores por defecto del proceso:** la activación en producción se pide al usuario cuando la tabla de staging esté completa (pregunta 1); cualquier cambio de Railway se presenta como `railway config plan` exacto para su aprobación (pregunta 2).
8. **Sockets en Railway.** Socket.IO usa el mismo dominio de API (`api.memo-clash…`, `api.staging.memo-clash…`), transporte WebSocket con polling de respaldo; el PR 5 verifica en staging (con el interruptor abierto solo en una prueba manual controlada, o en local con Docker) que el proxy de Railway mantiene la conexión.

## Ajustes para el PR 6

Prevalecen sobre la sección del PR 6.

1. **Corte en dos PR consecutivos, no apilados.** El PR 6a lleva inicio, volteos, presencia y pausa, gracia, inactividad, abandono voluntario y persistencia del resultado. El PR 6b lleva el ciclo de vida de la instancia: barrido de dueños sin latido (`owner-lost`), `SIGTERM` que cancela solo las partidas propias en curso (`server-update`, regla 29) y revalidación de sesión cada 10 minutos. El PR 6b se ramifica desde `main` después de fusionar el 6a. El interruptor `VERSUS_ENABLED` sigue cerrado hasta el PR 11.
2. **Inicio solo con ambos presentes (requisito del usuario).** La partida pasa a `playing` únicamente cuando los dos asientos tienen una conexión viva en el proceso dueño; estar sentado no basta. Antes de eso nadie puede voltear. Pruebas obligatorias: `flipBeforeOpponentJoinsIsRejected`, `flipWhilePausedIsRejected`, `flipOutOfTurnIsRejected` y `durationIgnoresWaitingTime` (la duración cuenta desde el primer volteo válido y descuenta las pausas). El primer turno y el mazo se sortean al iniciar.
3. **Latido según ADR-0021.** El latido es de 20 s (`INSTANCE_HEARTBEAT_MS`), no de 30 s. Las partidas en curso conservan la regla de 2 minutos sin latido. `claimStart` (ya fusionado) es la única puerta de inicio y exige la concesión.
4. **Estructura existente.** El código vive junto a `apps/server/src/socket/` (admisión, `rooms.ts`, `realtime.ts`, `roomEvents.ts`); las rutas `rooms/` del plan son orientativas. Las reglas de juego siguen en `versusReducer` de `packages/game`; cualquier cambio de regla lleva pruebas en `versus.test.ts`.
5. **Invariantes ya establecidas.** Orden de bloqueos (apodo → sesión → usuario → partidas → jugadores); `clock_timestamp()` leído después de los bloqueos; cada estado publicado sube `matches.state_version` bajo el bloqueo de la fila y respeta el cercado; `serializeRoomView` es la única frontera de salida y ningún payload lleva caras ocultas; el resultado se guarda (idempotente) antes de emitir `match:finished`.
6. **Tiempo controlable.** Temporizadores y reloj inyectables; ninguna prueba espera minutos reales.
