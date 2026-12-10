# ADR-0011: Salas: estado, admisión, presencia y revancha

- Estado: Aceptado
- Fecha: 2026-12-08
- Revisado: 2026-12-08 (revisión externa, hallazgos R8–R17, R24 y R32); 2026-12-09 (valores técnicos, cancelar reto, inactividad y reservas)
- Decididos por el usuario: la cuenta regresiva de 1 minuto para el retador ausente, la pausa cuando falta un jugador, las reglas de la revancha, cancelar un reto, el límite por inactividad y que una reserva cuente como partida activa.
- Relacionados: ADR-0004, ADR-0005, ADR-0007, ADR-0012, ADR-0014, ADR-0017, ADR-0018, ADR-0019

## Contexto

Una partida cambia varias veces por segundo, tiene temporizadores (espera tras un fallo, gracia por desconexión, oferta de revancha) y recibe eventos de dos jugadores que pueden llegar a la vez, tarde o repetidos. Sin reglas explícitas aparecen carreras: dos invitados entran al mismo reto, la desconexión tardía de un dispositivo reemplazado marca ausente al jugador que sigue conectado, o dos aceptaciones de revancha crean dos partidas.

## Opciones consideradas para el estado de la sala

1. **En memoria, en una sola instancia del servidor.**
   - A favor: simple y rápido.
   - En contra: un reinicio corta las partidas en curso; no escala horizontalmente.
2. **En Redis.**
   - A favor: sobrevive reinicios y permite varias instancias.
   - En contra: un servicio más que pagar y operar, sin necesidad a esta escala.

## Decisión

Opción 1, con las reglas siguientes.

### 1. Una cola por sala

Todo lo que afecta a una sala (comandos de los jugadores, entradas, desconexiones y temporizadores) se procesa **en orden, de uno en uno**, en una cola por sala. Así no hay carreras dentro del proceso.

### 2. Propiedad de las partidas y deploys

- Cada proceso genera un `instanceId` al arrancar y lo registra en Postgres. Envía un latido cada 30 s **solo mientras tiene partidas activas**, para que el servidor de staging pueda dormir cuando nadie juega (ADR-0016). Un dueño se da por muerto si tiene partidas activas y lleva 2 minutos sin latido.
- La instancia donde empieza una partida es su **dueña** (`matches.owner_instance`).
- Al recibir `SIGTERM`, la instancia deja de aceptar entradas, cancela **solo sus** partidas en curso (`cancel_reason = 'server-update'`), envía el estado final y cierra sus sockets. Los clientes se reconectan solos a la instancia nueva.
- Una instancia nueva **nunca** cancela partidas al arrancar, porque durante un deploy Railway mantiene ambas a la vez.
- Si un proceso muere sin cancelar, la limpieza (ADR-0017) cancela las partidas cuyo dueño lleva más de 2 minutos sin latido (`cancel_reason = 'owner-lost'`). La limpieza diaria es el respaldo; además, al arrancar y cada minuto, cada instancia cancela las partidas de dueños muertos, para que un jugador no espere hasta el día siguiente.
- Los retos en espera viven en Postgres y se reconstruyen en memoria en la instancia que recibe la siguiente entrada.
- Durante la superposición de un deploy, el retador puede seguir conectado a la instancia vieja mientras el invitado llega a la nueva. El invitado ve la cuenta regresiva de "retador ausente" hasta que el retador se reconecta, segundos después del `SIGTERM`.

### 3. Admisión al reto

- **Ver la vista previa** (`GET /api/matches/:code`) nunca consume el reto.
- **Asiento 0**: siempre es de `created_by`. Si el retador vuelve a entrar, retoma su asiento.
- **Asiento 1**: el primer invitado que entra lo **reserva**, insertando su fila en `match_players`. La clave `(match_id, seat)` hace que solo uno lo consiga aunque lleguen dos a la vez, incluso desde instancias distintas. La restricción única `(match_id, user_id)` impide que una misma identidad ocupe ambos asientos.
- Si quien ya tiene asiento vuelve a entrar, retoma ese asiento.
- Cualquier otra identidad recibe `full`.
- `expires_at` (24 h desde la creación) es el **plazo para empezar**. Si la partida no ha empezado a esa hora, el reto pasa a `expired` y la reserva se libera.
- "Crear mi propio reto" **libera** la reserva del invitado (borra su fila), así que otra persona puede usar el link.
- Las cuotas de ADR-0018 (máximo 3 retos abiertos y 1 partida activa por identidad) se revisan al crear y al entrar. **Una reserva de asiento cuenta como partida activa**: quien espera en un reto no puede reservar otro.
- **Cancelar reto**: mientras la partida no haya empezado, el retador puede cancelar su reto (`status = 'cancelled'`, `cancel_reason = 'creator-cancelled'`). Eso libera su cupo y la reserva del invitado, si la había. Quien abra el link después ve "Este reto fue cancelado".

### 4. Conexiones y pestañas

- Cada asiento tiene un **número de generación de conexión**.
- Valores: las instancias envían su latido cada **30 s**, y una instancia sin latido durante **2 min** se considera muerta (sección 2).
- Una conexión nueva del mismo asiento (otra pestaña con la misma cookie, u otro dispositivo con la misma cuenta) incrementa la generación y cierra la anterior con el motivo `replaced`. Esa pestaña muestra "La partida continúa en otra pestaña o dispositivo".
- Las desconexiones y los temporizadores de una generación vieja se ignoran.

### 5. Presencia, pausa y plazos

- **Retador ausente al llegar el invitado**: el invitado ve "El retador salió de la sala. Esperemos 1 minuto a ver si tiene el valor de enfrentarte", con una cuenta regresiva de 60 s.
  - Si el retador vuelve antes de que termine, la partida empieza.
  - Al terminar, el invitado elige "Seguir esperando" (el reto sigue abierto hasta `expires_at`) o "Crear mi propio reto". No se registra resultado.
- **Invitado ausente antes de empezar** (reservó su asiento y se fue): conserva la reserva hasta `expires_at`. El retador ve "Tu rival salió de la sala"; la partida empieza en cuanto ambos están conectados.
- **Desconexión durante la partida**:
  - La partida se **pausa**: se rechazan los volteos (`paused`) y corre una gracia de 60 s (`DISCONNECT_GRACE_MS`) para el ausente. Si había un fallo pendiente, se resuelve normalmente: las cartas se tapan y el turno pasa.
  - Si el ausente vuelve, la partida sigue. Si la gracia vence, el ausente pierde por abandono.
  - Si **ambos** están ausentes cuando vence el primer plazo, la partida se cancela sin resultado (`cancel_reason = 'both-absent'`).
- `room:leave` durante la partida es abandono inmediato.
- **Jugador inactivo**: no hay límite de tiempo por turno, pero sí por inactividad, para que un rival conectado que no juega no bloquee la partida.
  - Si el jugador en turno no voltea ninguna carta en **2 minutos** (`INACTIVITY_WARNING_MS`), ambos ven un aviso con cuenta regresiva.
  - Si llega a **3 minutos** (`INACTIVITY_FORFEIT_MS`), pierde por abandono (`forfeit_cause = 'inactivity'`).
  - El contador se reinicia con cada volteo y se detiene mientras la partida está en pausa.
- **Reglas de tiempo**:
  - Manda el reloj del servidor. Un plazo corre desde que **el servidor** detecta la desconexión (en ~15 s como máximo, ADR-0005), y vence cuando `ahora >= plazo`.
  - Cada temporizador recuerda la partida, la fase y la generación con que nació, y se revalida antes de actuar.
  - Si una reconexión entra a la cola antes que el vencimiento, gana la reconexión.
  - El servidor envía su hora (`serverNow`) y los plazos como fechas absolutas, y el cliente calcula su desfase para mostrar cuentas regresivas consistentes.

### 6. Comandos de los jugadores

- Todo comando lleva el `matchId` al que va dirigido. Si no coincide con la partida actual de la sala, se rechaza con `stale-match`; así un volteo atrasado nunca cae en la revancha.
- `card:flip` tiene confirmación: `{ ok: true }` o `{ ok: false, error: 'not-your-turn' | 'paused' | 'invalid' | 'stale-match' | 'rate-limited' }`. El cliente quita el estado de "volteando" al recibirla, o a los 3 s si no llega.
- El cliente **no guarda comandos de juego mientras está desconectado** (se desactiva el *buffer* de Socket.IO para ellos).
- No hace falta un id por comando: repetir un volteo ya se ignora por el estado del tablero.

### 7. Revancha

- **Estados**: `ninguna` → `ofrecida` (por un asiento, con `offerId`, vence en 30 s) → `aceptada`, `rechazada`, `vencida` o `cancelada` (si alguien sale o se desconecta).
- **Solicitudes cruzadas**: si un jugador pide revancha mientras la del otro está pendiente, se acepta sola.
- **Una sola partida nueva**: la primera aceptación crea exactamente una partida sucesora (`matches.rematch_of` es único). Una aceptación repetida devuelve esa misma partida.
- La partida sucesora tiene la misma dificultad y un nuevo sorteo de turno, y nace con los dos asientos ya reservados. Su código solo la identifica: nadie más puede entrar.

### 8. Contrato del estado (`RoomView`)

Todo lo que el jugador ve se puede reconstruir con el último `RoomView`, así que reconectarse es recibirlo de nuevo. Los eventos auxiliares (`opponent:presence`, `rematch:offered`, `match:finished`) solo son avisos.

```ts
interface RoomView {
  matchId: string
  code: string
  difficulty: Difficulty
  phase: 'waiting' | 'playing' | 'resolving' | 'paused' | 'finished' | 'cancelled' | 'expired'
  cancelReason: 'server-update' | 'both-absent' | 'owner-lost' | 'persistence-failure' | 'creator-cancelled' | null
  forfeitCause: 'disconnect' | 'leave' | 'inactivity' | null
  board: BoardCardView[]
  players: { seat: Seat; nickname: string; isGuest: boolean; moves: number; pairs: number; connected: boolean }[]
  turn: Seat
  you: Seat
  result: VersusResult | null
  deadlines: { waitingEndsAt?: string; absentSeat?: Seat; graceEndsAt?: string; inactivityForfeitAt?: string; rematchExpiresAt?: string }
  rematch: { state: 'none' | 'offered' | 'accepted' | 'rejected' | 'expired' | 'cancelled'; offeredBy?: Seat; nextMatchId?: string }
  serverNow: string
  version: number // crece dentro de cada matchId; el cliente solo compara versiones de la misma partida
}
```

`packages/game/src/protocol.ts` se actualiza con este contrato al implementar la fase 5. Es la primera versión publicada del protocolo (`PROTOCOL_VERSION = 1`), así que no hay compatibilidad que mantener todavía.

### 9. Persistencia de la partida

- **Al empezar**, antes del primer volteo y en una transacción: `status = 'playing'`, `started_at`, `owner_instance` y las dos filas de `match_players` con el apodo de ese momento.
- **Al terminar**: el reducer decide el resultado. Después, en una transacción idempotente (`… where status = 'playing'`), se guardan `finished`, `total_moves`, `end_reason`, los movimientos, los pares y el resultado de cada jugador. **Solo después** se envía el estado final a los clientes.
- Si la transacción falla, se reintenta 3 veces con espera creciente. Si sigue fallando, la partida se cancela (`cancel_reason = 'persistence-failure'`) y se registra para alertar (ADR-0018).
- Las salas terminadas se quitan de la memoria 5 minutos después de terminar; la ventana de revancha (30 s) cabe de sobra.

### 10. Accesibilidad de la partida

- Las cartas conservan su posición, y sus nombres accesibles nunca revelan información oculta ("Carta 5, boca abajo").
- Una región `aria-live="polite"` anuncia el cambio de turno, los volteos del rival ("Tu rival volteó la carta 5: zorro"), la pausa, la reanudación y el resultado.
- Las cuentas regresivas solo se anuncian a los 60, 30 y 10 segundos, y al terminar.
- Cuando no es tu turno, las cartas usan `aria-disabled` en lugar de `disabled`, para que el foco no se pierda.
- Al terminar, el foco pasa al diálogo de resultado; al reconectar, vuelve al tablero.

## Consecuencias

- Las carreras entre jugadores, pestañas, temporizadores e instancias quedan resueltas con tres herramientas: la cola por sala, las restricciones de Postgres y las generaciones de conexión. Cada regla necesita su test de integración (fase 5).
- Un deploy cancela las partidas en curso de la instancia vieja, avisando a los jugadores. Si esto deja de ser aceptable, se pasa a Redis con un ADR nuevo.
- La persistencia de resultados entra en la fase 5, no en la 6: una partida pública sin resultado guardado no se publica.
- Los textos nuevos (pausa, reemplazo de conexión, revancha, errores) van en es y en.
