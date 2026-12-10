# ADR-0012: Modelo de datos de partidas e historial

- Estado: Aceptado
- Fecha: 2026-12-08
- Revisado: 2026-12-08 (revisión externa, hallazgos R6, R7, R8, R16, R17, R20, R21 y R22); 2026-12-09 (duración de la partida y récord de tiempo)
- Relacionados: ADR-0006, ADR-0008, ADR-0009, ADR-0011, ADR-0017

## Contexto

La spec pide guardar, por partida: modo, dificultad, rival, movimientos y pares de cada jugador, movimientos totales, resultado y si hubo abandono. Pide también el historial y las estadísticas y la racha contra cada rival. Además, el modelo debe soportar la admisión atómica y la propiedad de las partidas (ADR-0011), el borrado anonimizado (ADR-0017) y las partidas en solitario enviadas desde el navegador.

## Decisión

### Tablas

- **Better Auth** crea `user`, `session`, `account` y `verification`; su esquema se genera dentro del esquema de Drizzle (ADR-0006). A `user` se le agrega `nickname` (ADR-0009).
- **`server_instances`**: `id`, `started_at`, `heartbeat_at`. Sirve para saber si la dueña de una partida sigue viva (ADR-0011).
- **`matches`**:

| Columna | Detalle |
|---|---|
| `id` | uuid |
| `code` | texto único; obligatorio en versus, generado con aleatoriedad criptográfica (ADR-0018) |
| `mode` | `solo` \| `versus` |
| `difficulty` | `easy` \| `medium` \| `hard` |
| `status` | `waiting` \| `playing` \| `finished` \| `expired` \| `cancelled` |
| `end_reason` | `completed` \| `forfeit` (solo en `finished`) |
| `forfeit_cause` | `disconnect` \| `leave` \| `inactivity` (solo si `end_reason = 'forfeit'`) |
| `cancel_reason` | `server-update` \| `both-absent` \| `owner-lost` \| `persistence-failure` \| `user-deleted` \| `creator-cancelled` (solo en `cancelled`) |
| `created_by` | id de usuario, admite nulo (FK `on delete set null`, ADR-0017) |
| `owner_instance` | `server_instances.id`, admite nulo |
| `created_at`, `expires_at`, `started_at`, `finished_at` | `timestamptz` (se guardan en UTC) |
| `total_moves` | entero |
| `duration_ms` | duración de la partida (ver "Duración"); nulo en partidas canceladas |
| `rematch_of` | `matches.id`, **único**: una partida tiene como mucho una revancha |
| `client_game_id` | uuid generado por el navegador; solo en partidas en solitario |
| `played_at` | cuándo terminó la partida en solitario según el navegador |

- **`match_players`**:

| Columna | Detalle |
|---|---|
| `match_id`, `seat` | clave primaria; `seat` 0 o 1 |
| `user_id` | admite nulo si el jugador fue borrado; **único por partida**: `(match_id, user_id)` |
| `nickname` | el apodo al **empezar** la partida; nulo si el jugador fue borrado |
| `deleted_kind` | `guest` \| `player` \| nulo; para mostrar "Invitado eliminado" o "Jugador eliminado" |
| `moves`, `pairs` | enteros |
| `outcome` | `win` \| `loss` \| `draw`; nulo en solitario |

- **`deletion_log`**: `user_id`, `deleted_at`, sin datos personales. Sirve para rechazar escrituras de identidades borradas y para reaplicar borrados tras restaurar un respaldo (ADR-0017).
- **Índices**: `match_players (user_id, match_id)` para el historial y las estadísticas; `matches (finished_at, id)` para paginar; único `(created_by, client_game_id)` para no duplicar partidas en solitario.

### Llaves foráneas

`user_id` y `created_by` nacen como texto en la primera migración (fase 3). Las llaves foráneas hacia `user`, con `on delete set null`, llegan con la migración de Better Auth (fase 4).

### Partidas en solitario

- Se registran **solo las victorias**, y solo si el jugador **ya tiene identidad al terminar**. No se registran reinicios ni partidas sin terminar.
- Son **resultados que declara el navegador**, no validados por el servidor como las partidas versus. El servidor revisa reglas básicas:
  - `pairs` coincide con la dificultad;
  - `moves >= pairs`;
  - `played_at` no está en el futuro (con 5 minutos de tolerancia) ni tiene más de 30 días.
- **Cola local y reintentos**: cada partida lleva un `client_game_id` (uuid) generado una sola vez, y la cola local guarda la identidad con la que se jugó. El servidor confirma cada elemento por separado y descarta duplicados por `(created_by, client_game_id)`, así que reintentar un lote no duplica nada.
- Al vincular una cuenta nueva, o al iniciar sesión con una existente, la cola se trata según ADR-0008. Los límites de tamaño de lote están en ADR-0018.
- Las partidas en solitario aparecen en el historial, pero **no** cuentan en las estadísticas por rival.

### Duración

- **Versus**: la mide el servidor, desde el **primer volteo** hasta el final de la partida, **sin contar las pausas** por desconexión. En una partida por abandono, se cuenta hasta el abandono.
- **Solitario**: la mide el navegador, del primer volteo a la victoria. Es un dato declarado: el servidor solo revisa que sea razonable (al menos 1 s por par y menos de 24 h).
- **Dónde se muestra**:
  - En la pantalla de resultado al terminar y en cada partida del historial ("12 movimientos · 2:35").
  - En solitario hay un **récord de partida más rápida** por dificultad, junto al de menos movimientos. Se guarda en el navegador, como el récord actual, así que funciona sin identidad ni conexión.
- **El reducer solitario sigue siendo puro**: el *hook* pasa la hora del volteo en la acción (por ejemplo, `{ type: 'select-card', cardId, at }`) y el reducer calcula la duración y el récord, sin leer el reloj. El cambio de reglas lleva sus tests en `gameReducer.test.ts`.

### Historial

- Ordenado por fecha de finalización: `finished_at` en versus y `played_at` en solitario, del más reciente al más antiguo, desempatando por `id`.
- Paginación por cursor sobre `(fecha, id)`, 20 partidas por página.
- Las fechas se guardan en UTC y se muestran en la zona horaria del jugador.
- Las partidas con rivales borrados siguen apareciendo, como "Invitado eliminado" o "Jugador eliminado".

### Estadísticas por rival y racha

- Se **calculan con consultas**, no se guardan: se une `match_players` consigo misma por `match_id`, solo en partidas versus `finished`.
- Victorias, derrotas y empates contra cada rival identificado. Los rivales borrados se **excluyen** de las estadísticas por rival (ADR-0017).
- **Racha actual**: se recorren los resultados contra ese rival del más reciente al más antiguo y se cuentan los iguales consecutivos. **Un empate corta la racha.** Ejemplos (del más reciente al más antiguo):
  - `V, V, D` → "2 victorias seguidas"
  - `D, V, V` → "1 derrota seguida"
  - `E, V, V` → sin racha
  - `V, E, V` → "1 victoria seguida"

## Consecuencias

- Sin contadores desnormalizados que mantener. Si las consultas se vuelven lentas, se agrega una vista materializada.
- Las restricciones de Postgres refuerzan las reglas de admisión y de revancha de ADR-0011, incluso entre instancias.
- El borrador del PR #16 debe ajustarse a este modelo: columnas nuevas y `user_id`, `nickname` y `created_by` que admiten nulo.
